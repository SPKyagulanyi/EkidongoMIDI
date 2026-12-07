//! Recovering a stuck keyboard connection: restart Windows' MIDI service with the app closed.

use crate::{applog, AppState};
use tauri::{AppHandle, State};

/// Windows' MIDI service (midisrv, Windows MIDI Services) can stop delivering to a program after a
/// USB device drops out (microsoft/MIDI #968, #1267). Measured here (Windows 11 build 26300): after
/// the service restarts, a program that was running cannot open MIDI ports again until it restarts,
/// and the service can fail to start while a MIDI program is open (0x800106CC), then start fine once
/// it is closed. So: close every port, hand over to a small script, and quit. The script waits for
/// this app to exit, restarts the service with retries (Windows asks the player for permission once),
/// then opens the app again, which reconnects by itself. Every step goes to the log.
#[tauri::command]
pub async fn restart_midi_service(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    applog::info("restarting Windows' MIDI service: closing every port, then handing over to the recovery script");
    *state.conn.lock().map_err(|e| e.to_string())? = None;
    if let Some(old) = state.controller.lock().map_err(|e| e.to_string())?.take() {
        old.close();
    }
    spawn_recovery_script()?;
    app.exit(0);
    Ok(())
}

/// How the last recovery restart went, if this launch is one: "0" restarted, "1" the service would not
/// start, "2" Windows was not given permission, "3" a MidiSrv process would not end (restart the computer).
pub(crate) static RECOVERY_RESULT: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();

#[tauri::command]
pub fn recovery_result() -> Option<String> {
    RECOVERY_RESULT.get().cloned().flatten()
}

/// PowerShell's -EncodedCommand: the script as UTF-16LE in base64 (no quoting problems).
fn encode_ps(script: &str) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let bytes: Vec<u8> = script.encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for c in bytes.chunks(3) {
        let n = (u32::from(c[0]) << 16) | (u32::from(*c.get(1).unwrap_or(&0)) << 8) | u32::from(*c.get(2).unwrap_or(&0));
        for i in 0..4 {
            if i <= c.len() {
                out.push(T[((n >> (18 - 6 * i)) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// A PowerShell single-quoted string.
fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// Runs elevated (see recovery_script).
const ELEVATED_SCRIPT: &str = "try { Stop-Service -Name midisrv -Force -ErrorAction Stop } catch {}; \
        for ($i = 0; $i -lt 10 -and (Get-Process -Name MidiSrv -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 500 }; \
        if (Get-Process -Name MidiSrv -ErrorAction SilentlyContinue) { \
            Get-Process -Name MidiSrv -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue; \
            for ($i = 0; $i -lt 10 -and (Get-Process -Name MidiSrv -ErrorAction SilentlyContinue); $i++) { Start-Sleep -Milliseconds 500 }; \
            if (Get-Process -Name MidiSrv -ErrorAction SilentlyContinue) { exit 3 } }; \
        for ($i = 0; $i -lt 3; $i++) { try { Start-Service -Name midisrv -ErrorAction Stop } catch {}; Start-Sleep -Seconds 2; \
            if ((Get-Service -Name midisrv).Status -eq 'Running') { exit 0 } }; exit 1";

/// The script for `spawn_recovery_script` (PowerShell), separate so it can be checked in tests.
fn recovery_script(pid: u32, exe: &str, log: &str) -> String {
    // Elevated part. Measured 2026-12-07: a stopped service can leave its MidiSrv.exe process behind,
    // holding the service's RPC endpoint, so every new start fails (0x800106CC, "duplicate endpoint");
    // and that process may not end even when forced (stuck in a driver): only a computer restart helps.
    // Exit 0 running, 1 would not start, 3 a MidiSrv process will not end (restart the computer).
    let elevated = ELEVATED_SCRIPT;
    // The log is opened with sharing (the app, or anything else, may hold it open).
    format!(
        "$log = {log}; function L($m) {{ try {{ $f = [IO.FileStream]::new($log, 'Append', 'Write', 'ReadWrite'); $w = [IO.StreamWriter]::new($f); \
        $w.WriteLine((Get-Date -Format 'yyyy-MM-dd HH:mm:ss.fff') + ' INFO  [recovery] ' + $m); $w.Close() }} catch {{}} }}; \
        L 'waiting for EkidongoMIDI to close'; try {{ Wait-Process -Id {pid} -Timeout 20 -ErrorAction Stop }} catch {{}}; \
        L 'asking Windows for permission to restart its MIDI service'; \
        try {{ $p = Start-Process -FilePath powershell.exe -Verb RunAs -WindowStyle Hidden -Wait -PassThru \
            -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand',{enc} -ErrorAction Stop; $code = $p.ExitCode }} \
        catch {{ $code = 2 }}; \
        L ('MIDI service: ' + $(switch ($code) {{ 0 {{ 'restarted' }} 2 {{ 'not restarted: no permission' }} 3 {{ 'a MidiSrv process will not end: restart the computer' }} default {{ 'would not start (' + (Get-Service -Name midisrv).Status + ')' }} }})); \
        L 'opening EkidongoMIDI again'; Start-Process -FilePath {exe} -ArgumentList ('--midi-recovery=' + $code)",
        log = ps_quote(log),
        pid = pid,
        enc = ps_quote(&encode_ps(elevated)),
        exe = ps_quote(exe),
    )
}

#[cfg(windows)]
fn spawn_recovery_script() -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let log = applog::dir().map(|d| d.join("ekidongo.log")).unwrap_or_default();
    let script = recovery_script(std::process::id(), &exe.to_string_lossy(), &log.to_string_lossy());
    std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", &encode_ps(&script)])
        .creation_flags(CREATE_NO_WINDOW)
        .spawn()
        .map_err(|e| format!("Could not start the recovery script: {e}"))?;
    Ok(())
}

#[cfg(not(windows))]
fn spawn_recovery_script() -> Result<(), String> {
    Err("Only on Windows.".into())
}

#[cfg(test)]
mod tests {
    use super::encode_ps;

    #[test]
    fn powershell_encoding_is_utf16le_base64() {
        assert_eq!(encode_ps("a"), "YQA=");
        assert_eq!(encode_ps("ab"), "YQBiAA==");
        assert_eq!(encode_ps("abc"), "YQBiAGMA");
    }

    /// The recovery script must parse (a syntax error would leave the player without the app).
    #[cfg(windows)]
    #[test]
    fn recovery_script_parses() {
        let script = super::recovery_script(1234, r"C:\Users\O'Brien\EkidongoMIDI\ekidongomidi-desktop.exe", r"C:\logs\ekidongo.log");
        let check = format!(
            "$e = $null; [void][System.Management.Automation.Language.Parser]::ParseInput([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('{}')), [ref]$null, [ref]$e); $e.Count",
            encode_ps(&script)
        );
        let out = std::process::Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Command", &check]).output().unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "0", "parse errors in: {script}");
        let check = format!(
            "$e = $null; [void][System.Management.Automation.Language.Parser]::ParseInput([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('{}')), [ref]$null, [ref]$e); $e.Count",
            encode_ps(super::ELEVATED_SCRIPT)
        );
        let out = std::process::Command::new("powershell.exe").args(["-NoProfile", "-NonInteractive", "-Command", &check]).output().unwrap();
        assert_eq!(String::from_utf8_lossy(&out.stdout).trim(), "0", "parse errors in the elevated script");
    }
}
