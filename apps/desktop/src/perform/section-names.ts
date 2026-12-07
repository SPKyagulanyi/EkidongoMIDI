/** Section ids as players read them: mainA → "Main A", fillB → "Fill". */
const SECTION_NAMES: Record<string, string> = { fillA: 'Fill', fillB: 'Fill', fillC: 'Fill', fillD: 'Fill', break: 'Break' };

export const sectionName = (id: string): string =>
  SECTION_NAMES[id] ?? id.replace(/^main/, 'Main ').replace(/^intro/, 'Intro ').replace(/^ending/, 'Ending ');
