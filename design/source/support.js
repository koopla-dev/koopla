// A minimal stand-in for the Claude Design viewer's support.js, so the
// artboards in this folder render in a plain browser (design/README.md).
//
// It implements only what the artboards use:
// - <helmet> children move into <head>.
// - The <script type="text/x-dc"> block defines `class Component extends DCLogic`.
//   Its props come from the defaults in `data-props`.
// - renderVals() returns the values that {{path}} expressions read in text and
//   attributes.
// - <sc-for list="{{xs}}" as="x"> repeats its children for each item.
// - <sc-if value="{{flag}}"> renders its children when the value is truthy.
// - on* attributes bind to the function the expression names.
// - setState() re-renders by patching the live DOM in place, so running CSS
//   animations are not restarted on every state change.
//
// Opened with ?settle (render.js does this), it also jumps every finite CSS
// animation and transition to its end, so a screenshot never catches an
// entrance animation part-way. Looping animations and timers keep running.
(() => {
  "use strict";

  const EXPR = /\{\{\s*([^}]*?)\s*\}\}/g;
  const SINGLE = /^\{\{\s*([^}]*?)\s*\}\}$/;
  const EVENTS = { onClick: "click", onChange: "change", onInput: "input" };

  function lookup(path, scope) {
    if (path === "true") return true;
    if (path === "false") return false;
    if (path === "null") return null;
    if (/^-?\d+(\.\d+)?$/.test(path)) return Number(path);
    let value = scope;
    for (const key of path.split(".")) {
      if (value === null || value === undefined) return undefined;
      value = value[key];
    }
    return value;
  }

  function interpolate(text, scope) {
    return text.replace(EXPR, (_, path) => {
      const value = lookup(path, scope);
      return value === null || value === undefined ? "" : String(value);
    });
  }

  function evaluate(attr, scope) {
    const single = SINGLE.exec(attr ?? "");
    return single ? lookup(single[1], scope) : interpolate(attr ?? "", scope);
  }

  function buildChildren(parent, scope, out) {
    for (const child of parent.childNodes) build(child, scope, out);
    return out;
  }

  function build(node, scope, out) {
    if (node.nodeType === Node.TEXT_NODE) {
      out.push(document.createTextNode(interpolate(node.data, scope)));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const tag = node.localName;
    if (tag === "sc-for") {
      const list = evaluate(node.getAttribute("list"), scope);
      const as = node.getAttribute("as") ?? "item";
      for (const item of Array.isArray(list) ? list : []) {
        buildChildren(node, { ...scope, [as]: item }, out);
      }
      return;
    }
    if (tag === "sc-if") {
      if (evaluate(node.getAttribute("value"), scope)) {
        buildChildren(node, scope, out);
      }
      return;
    }

    const el = node.cloneNode(false);
    el.dcHandlers = {};
    for (const { name, value } of [...node.attributes]) {
      const event = Object.entries(EVENTS).find(
        ([attr]) => attr.toLowerCase() === name.toLowerCase(),
      );
      if (event) {
        el.removeAttribute(name);
        const handler = evaluate(value, scope);
        if (typeof handler === "function") el.dcHandlers[event[1]] = handler;
        continue;
      }
      if (!value.includes("{{")) continue;
      const result = evaluate(value, scope);
      if (result === false || result === null || result === undefined) {
        el.removeAttribute(name);
      } else {
        el.setAttribute(name, result === true ? "" : String(result));
      }
    }
    for (const child of buildChildren(node, scope, [])) el.appendChild(child);
    out.push(el);
  }

  function bind(el, handlers) {
    el.dcHandlers = handlers;
    el.dcBound ??= new Set();
    for (const type of Object.keys(handlers)) {
      if (el.dcBound.has(type)) continue;
      el.dcBound.add(type);
      el.addEventListener(type, (event) => el.dcHandlers[type]?.(event));
    }
  }

  function syncValue(el) {
    if (el.hasAttribute("value") && "value" in el) {
      el.value = el.getAttribute("value");
    }
    if (el.localName === "input") el.checked = el.hasAttribute("checked");
  }

  function patchElement(live, next) {
    for (const { name } of [...live.attributes]) {
      if (!next.hasAttribute(name)) live.removeAttribute(name);
    }
    for (const { name, value } of [...next.attributes]) {
      if (live.getAttribute(name) !== value) live.setAttribute(name, value);
    }
    bind(live, next.dcHandlers ?? {});
    patchChildren(live, [...next.childNodes]);
    syncValue(live);
  }

  function adopt(next) {
    if (next.nodeType === Node.ELEMENT_NODE) {
      bind(next, next.dcHandlers ?? {});
      for (const child of next.querySelectorAll("*")) {
        bind(child, child.dcHandlers ?? {});
      }
      syncValue(next);
    }
    return next;
  }

  function patchChildren(parent, nextChildren) {
    const live = [...parent.childNodes];
    nextChildren.forEach((next, i) => {
      const current = live[i];
      if (!current) {
        parent.appendChild(adopt(next));
      } else if (
        current.nodeType !== next.nodeType ||
        current.nodeName !== next.nodeName ||
        current.namespaceURI !== next.namespaceURI
      ) {
        parent.replaceChild(adopt(next), current);
      } else if (current.nodeType === Node.TEXT_NODE) {
        if (current.data !== next.data) current.data = next.data;
      } else {
        patchElement(current, next);
      }
    });
    for (const extra of live.slice(nextChildren.length)) extra.remove();
  }

  class DCLogic {
    constructor(props) {
      this.props = props;
      this.state = {};
      this.dcScheduled = false;
    }

    setState(update) {
      const partial =
        typeof update === "function" ? update(this.state, this.props) : update;
      this.state = { ...this.state, ...partial };
      if (this.dcScheduled) return;
      this.dcScheduled = true;
      queueMicrotask(() => {
        this.dcScheduled = false;
        this.dcRender();
      });
    }
  }

  // Finishes every animation and transition that ends; skips the ones that
  // loop forever.
  function settle() {
    for (const animation of document.getAnimations()) {
      const { endTime } = animation.effect?.getComputedTiming() ?? {};
      if (Number.isFinite(endTime)) animation.finish();
    }
  }

  function defaultProps(script) {
    const spec = JSON.parse(script.dataset.props ?? "{}");
    const props = {};
    for (const [key, value] of Object.entries(spec)) {
      if (!key.startsWith("$") && value && "default" in value) {
        props[key] = value.default;
      }
    }
    return props;
  }

  function mount() {
    const root = document.querySelector("x-dc");
    const script = document.querySelector('script[type="text/x-dc"]');
    if (!root || !script) return;

    for (const helmet of root.querySelectorAll("helmet")) {
      document.head.append(...helmet.childNodes);
      helmet.remove();
    }
    root.style.display = "contents";

    const template = document.createElement("template");
    template.content.append(...root.childNodes);

    // The artboard's own component code, from the same file.
    const Component = new Function(
      "DCLogic",
      `${script.textContent}\nreturn Component;`,
    )(DCLogic);
    const component = new Component(defaultProps(script));
    const settling = new URLSearchParams(location.search).has("settle");
    component.dcRender = () => {
      const scope = component.renderVals();
      patchChildren(root, buildChildren(template.content, scope, []));
      if (settling) settle();
    };
    component.dcRender();
    component.componentDidMount?.();
    if (settling) {
      document.addEventListener("animationstart", settle);
      document.addEventListener("transitionrun", settle);
      document.fonts.ready.then(settle, settle);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mount);
  } else {
    mount();
  }
})();
