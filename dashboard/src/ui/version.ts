/** "v0.1.0" for a release, the bare version otherwise ("dev"). */
export function versionText(version: string): string {
  return /^\d/.test(version) ? `v${version}` : version;
}
