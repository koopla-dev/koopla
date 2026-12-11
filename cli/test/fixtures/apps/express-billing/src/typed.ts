// A Standard Schema whose types are T, so the app's own interfaces name its
// schemas. It accepts every value: the fixture is read, never run.
export interface Typed<T> {
  readonly "~standard": {
    readonly version: 1;
    readonly vendor: "billing";
    readonly validate: (value: unknown) => { readonly value: T };
    readonly types: { readonly input: T; readonly output: T };
  };
}

export function typed<T>(): Typed<T> {
  return {
    "~standard": {
      version: 1,
      vendor: "billing",
      validate: (value) => ({ value: value as T }),
      types: undefined as never,
    },
  };
}
