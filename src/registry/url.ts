/** The URL without credentials, safe to write to a file that gets committed. */
export function publicUrl(url: string): string {
  const m = /^([a-z][a-z0-9+.-]*:\/\/)([^/@]*(?:@[^/@]*)*)@(.*)$/i.exec(url);
  if (!m) return url;
  const [, scheme = '', user = '', rest = ''] = m;
  // Over SSH the user name is part of the address; over HTTPS it may itself be a token.
  if (/^https?:/i.test(scheme)) return scheme + rest;
  return `${scheme}${user.replace(/:.*$/, '')}@${rest}`;
}

/** True if both URLs lead to the same repository, e.g. over SSH and HTTPS. */
export const sameRepo = (a: string, b: string): boolean => repoKey(a) === repoKey(b);

function repoKey(url: string): string {
  const trimmed = publicUrl(url.trim())
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '');
  const web = /^(?:https?|ssh|git):\/\/(?:[^/@]*@)?([^/:]+)(?::\d+)?\/+(.+)$/i.exec(trimmed);
  const scp = /^(?:[^/@:]+@)?([^/:]{2,}):(?!\/\/)\/*(.+)$/.exec(trimmed);
  const m = web ?? scp;
  return m ? `${m[1]}/${m[2]}`.toLowerCase() : trimmed;
}
