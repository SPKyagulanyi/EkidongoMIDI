/**
 * Contributor licence agreement check, shared by the two CLA workflows.
 *
 * Signing = posting the exact sentence below as a comment on a pull request. Signatures are stored
 * on the `cla-signatures` branch. Sets the "CLA" commit status on the pull request.
 *
 * Security: this always runs from the default branch (never code from a pull request) and only
 * reads the pull request's author and comments through the GitHub API.
 */
const PHRASE = 'I have read the CLA and I agree to its terms.';
const BRANCH = 'cla-signatures';
const FILE = 'signatures.json';

module.exports = async function checkCla({ github, context, core, number }) {
  const { owner, repo } = context.repo;
  const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: number });
  const author = pr.user;

  // The maintainer and bots (Dependabot) don't sign.
  if (author.login === owner || author.type === 'Bot') {
    core.info(`${author.login} does not need to sign.`);
    return;
  }

  // Load signatures (create the branch the first time).
  let signatures = [];
  let sha;
  try {
    const { data } = await github.rest.repos.getContent({ owner, repo, path: FILE, ref: BRANCH });
    signatures = JSON.parse(Buffer.from(data.content, 'base64').toString('utf8'));
    sha = data.sha;
  } catch (e) {
    if (e.status !== 404) throw e;
    const { data: main } = await github.rest.git.getRef({ owner, repo, ref: `heads/${pr.base.repo.default_branch}` });
    try {
      await github.rest.git.createRef({ owner, repo, ref: `refs/heads/${BRANCH}`, sha: main.object.sha });
    } catch (err) {
      if (err.status !== 422) throw err; // branch exists, file doesn't yet
    }
  }

  let signed = signatures.some((s) => s.id === author.id);
  if (!signed) {
    const comments = await github.paginate(github.rest.issues.listComments, { owner, repo, issue_number: number });
    const signing = comments.find((c) => c.user.id === author.id && c.body.trim() === PHRASE);
    if (signing) {
      signatures.push({ login: author.login, id: author.id, date: signing.created_at, pr: number, comment: signing.html_url });
      await github.rest.repos.createOrUpdateFileContents({
        owner, repo, path: FILE, branch: BRANCH, sha,
        message: `CLA signed by @${author.login} in #${number}`,
        content: Buffer.from(JSON.stringify(signatures, null, 2) + '\n').toString('base64'),
      });
      signed = true;
    }
  }

  await github.rest.repos.createCommitStatus({
    owner, repo, sha: pr.head.sha, state: signed ? 'success' : 'failure', context: 'CLA',
    description: signed ? 'Contributor licence agreement signed' : 'Please sign the contributor licence agreement',
    target_url: `https://github.com/${owner}/${repo}/blob/${pr.base.repo.default_branch}/CLA.md`,
  });

  if (!signed) {
    const marker = '<!-- cla-check -->';
    const comments = await github.paginate(github.rest.issues.listComments, { owner, repo, issue_number: number });
    if (!comments.some((c) => c.body.includes(marker))) {
      await github.rest.issues.createComment({
        owner, repo, issue_number: number,
        body: `${marker}\nThanks for contributing! Before this can be merged, please read the [contributor licence agreement](https://github.com/${owner}/${repo}/blob/${pr.base.repo.default_branch}/CLA.md) and sign it by posting this comment exactly:\n\n> ${PHRASE}\n\nYou only need to sign once.`,
      });
    }
    core.setFailed(`${author.login} has not signed the CLA yet.`);
  }
};
