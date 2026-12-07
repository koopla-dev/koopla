/**
 * The environment for a child: the test's own, without any KOOPLA_*
 * variable a developer may have set, plus only the ones given (ADR-0018 §4).
 */
export function childEnv(
  vars: Readonly<Record<string, string>> = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (!name.startsWith("KOOPLA_")) {
      env[name] = value;
    }
  }
  return { ...env, NEXT_TELEMETRY_DISABLED: "1", ...vars };
}
