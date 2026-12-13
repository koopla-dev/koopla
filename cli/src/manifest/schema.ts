// ts.Type → JSON Schema 2020-12 within spec §5's rules, and the gaps: the
// types init can't describe (ADR-0014 §4). It never fails on a type and
// never guesses one: at a gap it writes {}, which accepts any value.
import type { Node, Symbol as TsSymbol, Type, TypeReference } from "typescript";
import type { JsonObject, JsonValue } from "../kit/index.js";
import type {
  ActionCandidate,
  EventCandidate,
  GapReason,
  PropertySource,
  TypeSource,
} from "./finders/finder.js";
import type { Generated } from "./merge.js";
import { pointer, pointerOf } from "./pointer.js";
import { pathOf, type Scan } from "./program.js";

export interface Gap {
  /** An RFC 6901 pointer into koopla.json. */
  readonly at: string;
  /** The dotted path people read: refund_order.input.reason */
  readonly path: string;
  readonly reason: GapReason;
  /** Where the type is written, relative to the app root. */
  readonly file: string;
  readonly line: number;
  /** Python: the type's name as the code writes it, "Any" or "Callable". */
  readonly type?: string;
  /** Python: a Flask request body, which Flask never types. */
  readonly body?: true;
}

/** Where a schema goes: an action's input, output or an event's payload. */
export interface Place {
  /** /actions/refund_order/input */
  readonly at: string;
  /** refund_order.input */
  readonly path: string;
  /** An action's input root must be an object (spec §5). */
  readonly inputRoot?: boolean;
}

export interface BuiltSchemas {
  /** One schema per place, in the order asked. */
  readonly schemas: readonly JsonObject[];
  /** Named types, by name: the manifest's schemas. */
  readonly named: Readonly<Record<string, JsonObject>>;
  readonly gaps: readonly Gap[];
}

const SCHEMA_NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/u;

/**
 * Builds every schema in one go, so a name two declarations share is
 * inlined everywhere it's used, and no name depends on another file.
 */
export function buildSchemas(
  scan: Scan,
  requests: readonly { readonly source: TypeSource; readonly place: Place }[],
): BuiltSchemas {
  const survey = new Builder(scan, new Set());
  for (const request of requests) survey.build(request.source, request.place);
  const builder = new Builder(scan, survey.sharedNames());
  const schemas = requests.map((request) =>
    builder.build(request.source, request.place),
  );
  return { schemas, named: builder.named(), gaps: builder.gaps };
}

interface Walk {
  readonly at: string;
  readonly path: string;
  /** Where the type is written, for a gap's line. */
  readonly node: Node;
  /** Anonymous object types being walked, to stop at recursion. */
  readonly stack: readonly Type[];
}

class Builder {
  readonly gaps: Gap[] = [];
  readonly #named = new Map<TsSymbol, { name: string; schema?: JsonObject }>();
  readonly #names = new Map<string, Set<TsSymbol>>();
  readonly #own: ReadonlySet<string>;

  constructor(
    private readonly scan: Scan,
    private readonly shared: ReadonlySet<string>,
  ) {
    this.#own = new Set(scan.files.map((file) => file.fileName));
  }

  /** Names more than one declaration uses: these are inlined. */
  sharedNames(): Set<string> {
    return new Set(
      [...this.#names]
        .filter(([, symbols]) => symbols.size > 1)
        .map(([n]) => n),
    );
  }

  named(): Record<string, JsonObject> {
    return Object.fromEntries(
      [...this.#named.values()]
        .filter((entry) => entry.schema !== undefined)
        .map((entry) => [entry.name, entry.schema ?? {}]),
    );
  }

  build(source: TypeSource, place: Place): JsonObject {
    const schema = this.source(source, place);
    if (place.inputRoot === true && Object.keys(schema).length === 0)
      return { type: "object" };
    return schema;
  }

  private source(source: TypeSource, place: Place): JsonObject {
    switch (source.kind) {
      case "missing":
        return this.gap("missing", { ...place, node: source.node, stack: [] });
      case "type":
        return this.type(source.type, {
          ...place,
          node: source.node,
          stack: [],
        });
      case "union": {
        const members = source.types.map((type) =>
          this.type(type, { ...place, node: source.node, stack: [] }),
        );
        return anyOf(members);
      }
      case "object":
        return this.object(source.properties, place);
    }
  }

  private object(
    properties: readonly PropertySource[],
    place: Place,
  ): JsonObject {
    const { checker } = this.scan;
    const props: Record<string, JsonObject> = {};
    const required: string[] = [];
    const add = (name: string, schema: JsonObject, optional: boolean): void => {
      props[name] = schema;
      if (!optional && !required.includes(name)) required.push(name);
    };
    for (const property of properties) {
      const at =
        property.kind === "spread"
          ? place.at
          : `${place.at}/properties/${pointerOf(property.name)}`;
      switch (property.kind) {
        case "param":
          add(
            property.name,
            property.rest
              ? { type: "array", items: { type: "string" } }
              : { type: "string" },
            false,
          );
          break;
        case "property":
          add(
            property.name,
            this.type(property.type, {
              at,
              path: `${place.path}.${property.name}`,
              node: property.node,
              stack: [],
            }),
            property.optional,
          );
          break;
        case "missing":
          add(
            property.name,
            this.gap("missing", {
              at,
              path: `${place.path}.${property.name}`,
              node: property.node,
              stack: [],
            }),
            false,
          );
          break;
        case "spread":
          for (const symbol of checker.getPropertiesOfType(property.type)) {
            const field = this.property(symbol, {
              at: place.at,
              path: place.path,
              node: property.node,
              stack: [],
            });
            if (field !== undefined)
              add(symbol.getName(), field.schema, field.optional);
          }
          break;
      }
    }
    return objectSchema(props, required);
  }

  private type(type: Type, walk: Walk): JsonObject {
    const { ts } = this.scan;
    const f = type.flags;
    if (f & ts.TypeFlags.Any) return this.gap("any", walk);
    if (f & ts.TypeFlags.Unknown) return this.gap("unknown", walk);
    if (f & ts.TypeFlags.Never) return this.gap("never", walk);
    if (f & ts.TypeFlags.BigIntLike) return this.gap("bigint", walk);
    if (f & ts.TypeFlags.ESSymbolLike) return this.gap("symbol", walk);
    if (f & (ts.TypeFlags.Void | ts.TypeFlags.Undefined | ts.TypeFlags.Null))
      return { type: "null" };
    if (f & ts.TypeFlags.Boolean) return { type: "boolean" };
    if (f & ts.TypeFlags.Object) {
      const json = this.toJson(type, walk);
      if (json !== undefined) return json;
    }
    const ref = this.ref(type, walk);
    if (ref !== undefined) return ref;
    return this.shape(type, walk);
  }

  /** The type's own schema, never a $ref to it. */
  private shape(type: Type, walk: Walk): JsonObject {
    const { ts, checker } = this.scan;
    const f = type.flags;
    if (type.isStringLiteral() || type.isNumberLiteral())
      return { const: type.value };
    if (f & ts.TypeFlags.BooleanLiteral)
      return { const: checker.typeToString(type) === "true" };
    if (
      f &
      (ts.TypeFlags.String |
        ts.TypeFlags.TemplateLiteral |
        ts.TypeFlags.StringMapping)
    )
      return { type: "string" };
    if (f & ts.TypeFlags.Number) return { type: "number" };
    if (type.isUnion()) return this.union(type.types, walk);
    if (f & ts.TypeFlags.Object || type.isIntersection())
      return this.objectType(type, walk);
    return this.gap("unknown", walk);
  }

  private union(types: readonly Type[], walk: Walk): JsonObject {
    const { ts } = this.scan;
    const values: JsonValue[] = [];
    const primitives = new Set<string>();
    let literalsOnly = true;
    let primitivesOnly = true;
    const rest: Type[] = [];
    const booleans = types.filter((t) => t.flags & ts.TypeFlags.BooleanLiteral);
    const bothBooleans = booleans.length === 2;
    for (const member of types) {
      if (
        member.flags &
        (ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Null)
      ) {
        values.push(null);
        primitives.add("null");
        continue;
      }
      if (bothBooleans && member.flags & ts.TypeFlags.BooleanLiteral) {
        literalsOnly = false;
        primitives.add("boolean");
        continue;
      }
      const shape =
        this.ref(member, walk) === undefined
          ? this.shape(member, walk)
          : undefined;
      if (
        shape !== undefined &&
        "const" in shape &&
        Object.keys(shape).length === 1
      ) {
        values.push(shape["const"] ?? null);
        primitivesOnly = false;
        continue;
      }
      literalsOnly = false;
      const simple =
        shape !== undefined &&
        Object.keys(shape).length === 1 &&
        typeof shape["type"] === "string"
          ? shape["type"]
          : undefined;
      if (simple !== undefined) primitives.add(simple);
      else {
        primitivesOnly = false;
        rest.push(member);
      }
    }
    if (literalsOnly) {
      const sorted = sortValues(values);
      return sorted.length === 1
        ? { const: sorted[0] ?? null }
        : { enum: sorted };
    }
    if (primitivesOnly && rest.length === 0) {
      const sorted = [...primitives].sort();
      return sorted.length === 1
        ? { type: sorted[0] ?? "null" }
        : { type: sorted };
    }
    // Anything else: every member's schema, sorted, so the order never
    // depends on the checker.
    return anyOf(
      types
        .filter(
          (t) => !(t.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Void)),
        )
        .map((member) => this.type(member, walk)),
    );
  }

  /** A type with toJSON(): what it returns. Date is a date-time string. */
  private toJson(type: Type, walk: Walk): JsonObject | undefined {
    const { checker } = this.scan;
    const symbol = type.getSymbol();
    if (symbol?.getName() === "Date" && !this.isOwn(symbol))
      return { type: "string", format: "date-time" };
    const toJSON = checker.getPropertyOfType(type, "toJSON");
    if (toJSON === undefined) return undefined;
    const signature = checker
      .getTypeOfSymbolAtLocation(toJSON, walk.node)
      .getCallSignatures()[0];
    return signature === undefined
      ? undefined
      : this.type(signature.getReturnType(), walk);
  }

  private objectType(type: Type, walk: Walk): JsonObject {
    const { checker } = this.scan;
    const symbolName = type.getSymbol()?.getName();
    if (symbolName !== undefined && /^(?:Readonly|Weak)?Map$/u.test(symbolName))
      return this.gap("map", walk);
    if (symbolName !== undefined && /^(?:Readonly|Weak)?Set$/u.test(symbolName))
      return this.gap("set", walk);
    if (checker.isTupleType(type)) {
      const elements = checker.getTypeArguments(type as TypeReference);
      return {
        type: "array",
        prefixItems: elements.map((element, i) =>
          this.type(element, {
            ...walk,
            at: `${walk.at}/prefixItems/${String(i)}`,
            path: `${walk.path}[${String(i)}]`,
          }),
        ),
        minItems: elements.length,
        maxItems: elements.length,
      };
    }
    if (checker.isArrayType(type)) {
      const [element] = checker.getTypeArguments(type as TypeReference);
      return {
        type: "array",
        items:
          element === undefined
            ? {}
            : this.type(element, {
                ...walk,
                at: `${walk.at}/items`,
                path: `${walk.path}[]`,
              }),
      };
    }
    const properties = checker.getPropertiesOfType(type);
    if (properties.length === 0 && type.getCallSignatures().length > 0)
      return this.gap("function", walk);
    if (walk.stack.includes(type)) return this.gap("recursive", walk);
    const inner = { ...walk, stack: [...walk.stack, type] };
    const props: Record<string, JsonObject> = {};
    const required: string[] = [];
    for (const symbol of properties) {
      const field = this.property(symbol, inner);
      if (field === undefined) continue;
      props[symbol.getName()] = field.schema;
      if (!field.optional) required.push(symbol.getName());
    }
    const index = checker
      .getIndexInfosOfType(type)
      .find((info) => info.keyType.flags & this.scan.ts.TypeFlags.String);
    const extra =
      index === undefined
        ? undefined
        : this.type(index.type, {
            ...inner,
            at: `${walk.at}/additionalProperties`,
            path: `${walk.path}.*`,
          });
    return objectSchema(props, required, extra);
  }

  /** One property: undefined when JSON.stringify would leave it out. */
  private property(
    symbol: TsSymbol,
    walk: Walk,
  ): { schema: JsonObject; optional: boolean } | undefined {
    const { ts, checker } = this.scan;
    const declaration = symbol.valueDeclaration ?? symbol.declarations?.[0];
    const node = declaration ?? walk.node;
    let type = checker.getTypeOfSymbolAtLocation(symbol, node);
    if (symbol.flags & ts.SymbolFlags.Method) return undefined;
    if (
      type.getCallSignatures().length > 0 &&
      checker.getPropertiesOfType(type).length === 0
    )
      return undefined;
    let optional = (symbol.flags & ts.SymbolFlags.Optional) !== 0;
    if (
      type.isUnion() &&
      type.types.some((t) => t.flags & ts.TypeFlags.Undefined)
    ) {
      optional = true;
      const kept = type.types.filter(
        (t) => !(t.flags & ts.TypeFlags.Undefined),
      );
      type = kept.length === 1 && kept[0] !== undefined ? kept[0] : type;
    }
    const name = symbol.getName();
    const schema = this.type(type, {
      at: `${walk.at}/properties/${pointerOf(name)}`,
      path: `${walk.path}.${name}`,
      node,
      stack: walk.stack,
    });
    return { schema: withDescription(schema, this.docs(symbol)), optional };
  }

  /** A named, non-generic type from the app's own files: a $ref. */
  private ref(type: Type, walk: Walk): JsonObject | undefined {
    const { ts, checker } = this.scan;
    const symbol = type.aliasSymbol ?? type.getSymbol();
    if (symbol === undefined || !this.isOwn(symbol)) return undefined;
    if (type.aliasSymbol !== undefined) {
      if ((type.aliasTypeArguments ?? []).length > 0) return undefined;
    } else {
      const kinds =
        ts.SymbolFlags.Interface | ts.SymbolFlags.Class | ts.SymbolFlags.Enum;
      if (!(symbol.flags & kinds)) return undefined;
      if (
        type.flags & ts.TypeFlags.Object &&
        checker.getTypeArguments(type as TypeReference).length > 0
      )
        return undefined;
    }
    const name = symbol.getName();
    if (!SCHEMA_NAME.test(name)) return undefined;
    const users = this.#names.get(name) ?? new Set();
    users.add(symbol);
    this.#names.set(name, users);
    if (this.shared.has(name)) return undefined;
    if (!this.#named.has(symbol)) {
      const entry: { name: string; schema?: JsonObject } = { name };
      this.#named.set(symbol, entry);
      const at = `/schemas/${pointerOf(name)}`;
      entry.schema = withDescription(
        this.shape(type, { at, path: name, node: walk.node, stack: [] }),
        this.docs(symbol),
      );
    }
    return { $ref: `#/schemas/${name}` };
  }

  private isOwn(symbol: TsSymbol): boolean {
    return (symbol.declarations ?? []).some((d) =>
      this.#own.has(d.getSourceFile().fileName),
    );
  }

  private docs(symbol: TsSymbol): string | undefined {
    const text = this.scan.ts
      .displayPartsToString(symbol.getDocumentationComment(this.scan.checker))
      .trim();
    return text === "" ? undefined : text;
  }

  private gap(reason: GapReason, walk: Walk): JsonObject {
    const file = walk.node.getSourceFile();
    if (!this.gaps.some((gap) => gap.at === walk.at)) {
      this.gaps.push({
        at: walk.at,
        path: walk.path,
        reason,
        file: pathOf(this.scan.project.root, file.fileName),
        line:
          file.getLineAndCharacterOfPosition(walk.node.getStart(file)).line + 1,
      });
    }
    return {};
  }
}

function objectSchema(
  properties: Record<string, JsonObject>,
  required: readonly string[],
  additional?: JsonObject,
): JsonObject {
  return {
    type: "object",
    ...(Object.keys(properties).length > 0 ? { properties } : {}),
    ...(required.length > 0 ? { required: [...required] } : {}),
    ...(additional === undefined ? {} : { additionalProperties: additional }),
  };
}

function withDescription(
  schema: JsonObject,
  description: string | undefined,
): JsonObject {
  return description === undefined ? schema : { ...schema, description };
}

/** Distinct schemas, sorted; one alone is itself. */
function anyOf(members: readonly JsonObject[]): JsonObject {
  const unique = [
    ...new Map(members.map((m) => [JSON.stringify(m), m])).entries(),
  ]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, m]) => m);
  if (unique.length === 1 && unique[0] !== undefined) return unique[0];
  if (unique.some((m) => Object.keys(m).length === 0)) return {};
  return { anyOf: unique };
}

function sortValues(values: readonly JsonValue[]): JsonValue[] {
  return [...new Map(values.map((v) => [JSON.stringify(v), v])).entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, v]) => v);
}

/**
 * The entries the code describes for the chosen candidates, with their
 * schemas built in one go: what merge takes as "generated".
 */
export function generateEntries(
  scan: Scan,
  actions: readonly ActionCandidate[],
  events: readonly EventCandidate[],
): { readonly generated: Generated; readonly gaps: readonly Gap[] } {
  const requests = [
    ...actions.flatMap((action) => [
      {
        source: action.input,
        place: {
          at: pointer("actions", action.name, "input"),
          path: `${action.name}.input`,
          inputRoot: true,
        },
      },
      {
        source: action.output,
        place: {
          at: pointer("actions", action.name, "output"),
          path: `${action.name}.output`,
        },
      },
    ]),
    ...events.map((event) => ({
      source: event.payload,
      place: {
        at: pointer("events", event.name, "payload"),
        path: `${event.name}.payload`,
      },
    })),
  ];
  const built = buildSchemas(scan, requests);
  const schema = (i: number): JsonObject => built.schemas[i] ?? {};
  const actionEntries = Object.fromEntries(
    actions.map((action, i) => [
      action.name,
      {
        ...(action.description === undefined
          ? {}
          : { description: action.description }),
        input: schema(i * 2),
        output: schema(i * 2 + 1),
        ...(action.idempotent === true ? { idempotent: true } : {}),
      },
    ]),
  );
  const eventEntries = Object.fromEntries(
    events.map((event, i) => [
      event.name,
      {
        ...(event.description === undefined
          ? {}
          : { description: event.description }),
        payload: schema(actions.length * 2 + i),
      },
    ]),
  );
  return {
    generated: {
      actions: actionEntries,
      events: eventEntries,
      schemas: built.named,
      gaps: new Set(built.gaps.map((gap) => gap.at)),
    },
    gaps: built.gaps,
  };
}
