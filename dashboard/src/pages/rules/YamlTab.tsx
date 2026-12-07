import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Icon } from "../../ui/Icon.js";
import type { Definition } from "./model.js";
import { Delayed, RetryButton, SECONDARY } from "./parts.js";
import {
  download,
  downloadName,
  pullCommand,
  toYaml,
  yamlLines,
} from "./yaml.js";

/** Says something in the page's polite live region. */
type Announce = (text: string) => void;

/** The YAML tab (Rules.dc.html, spec §7): the box, Copy and Download. */
export function YamlTab({
  def,
  source,
  version,
  isNew,
  editing,
  announce,
}: {
  def: Definition;
  source: string;
  version: "deployed" | "draft";
  isNew: boolean;
  editing: boolean;
  announce: Announce;
}) {
  // A query, so the text is the same for the same definition, and `yaml`
  // loads once.
  const yaml = useQuery({
    queryKey: ["yaml", def] as const,
    queryFn: () => toYaml(def),
    staleTime: Infinity,
    retry: false,
  });
  const name = downloadName(source);
  const file = source.split("/").pop() ?? name;
  return (
    <div>
      {editing && (
        <p className="m-0 mb-12 text-12-5 text-text-subtle">
          Edit in the Mapping tab. The YAML follows the form.
        </p>
      )}
      {version === "draft" && !editing && (
        <ExportSteps source={source} isNew={isNew} announce={announce} />
      )}
      <div className="mb-8 flex flex-wrap items-center justify-between gap-8">
        <p className="m-0 font-mono text-12 text-text-subtle">{source}</p>
        <div className="flex gap-8">
          <CopyYaml text={yaml.data} announce={announce} />
          <button
            type="button"
            disabled={yaml.data === undefined}
            onClick={() => {
              if (yaml.data !== undefined) download(yaml.data, name);
            }}
            className={`${SECONDARY} h-control px-12`}
          >
            Download
          </button>
        </div>
      </div>
      {yaml.isError ? (
        <div className="flex items-center gap-10 text-13 text-text-muted">
          Couldn't load the YAML view.
          <RetryButton onClick={() => void yaml.refetch()} />
        </div>
      ) : (
        <div
          // A keyboard can scroll the box sideways (spec §7.1).
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable region must be focusable (WCAG 2.1.1)
          tabIndex={0}
          role="region"
          aria-label={`${file}, YAML`}
          aria-busy={yaml.isPending || undefined}
          className="focus-ring overflow-x-auto rounded-12 border border-border-row bg-bg-canvas px-18 py-16"
        >
          {yaml.data === undefined ? (
            <Delayed>
              {Array.from({ length: 10 }, (_, i) => (
                <span
                  key={i}
                  aria-hidden="true"
                  className="my-8 block h-12 w-160 rounded-4 bg-bg-control"
                />
              ))}
            </Delayed>
          ) : (
            yamlLines(yaml.data).map((l, i) => (
              <div
                key={i}
                className="flex gap-16 font-mono text-13 leading-180 whitespace-pre"
              >
                <span
                  aria-hidden="true"
                  className="w-18 flex-none text-right text-text-disabled"
                >
                  {i + 1}
                </span>
                <span>
                  {l.indent}
                  <span className="text-text-primary">{l.key}</span>
                  <span className="text-text-subtle">{l.colon}</span>
                  {l.value !== "" && " "}
                  <span className="text-accent-fg">
                    <bdi>{l.value}</bdi>
                  </span>
                </span>
              </div>
            ))
          )}
        </div>
      )}
      {version === "deployed" && (
        <p className="m-0 mt-12 text-12-5 text-text-subtle">
          As the hub holds it. Comments in your file aren't sent to the hub, so
          they aren't here.
        </p>
      )}
    </div>
  );
}

function CopyYaml({
  text,
  announce,
}: {
  text: string | undefined;
  announce: Announce;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  return (
    <button
      type="button"
      disabled={text === undefined}
      onClick={() => {
        if (text === undefined) return;
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          announce("Copied");
          clearTimeout(timer.current);
          timer.current = setTimeout(() => {
            setCopied(false);
          }, 1_400);
        });
      }}
      className={`${SECONDARY} h-control px-12 ${copied ? "text-accent-fg" : ""}`}
    >
      {copied ? "Copied" : "Copy YAML"}
    </button>
  );
}

/** The export steps over a draft's YAML (spec §7.3). */
function ExportSteps({
  source,
  isNew,
  announce,
}: {
  source: string;
  isNew: boolean;
  announce: Announce;
}) {
  const pull = pullCommand(source);
  const apply = "npx koopla rules apply";
  const step = "flex gap-10";
  const n = "font-mono text-text-subtle";
  const code = "font-mono text-text-secondary";
  return (
    <div className="mb-14">
      <ol className="m-0 flex list-none flex-col gap-6 p-0 text-13 text-text-muted">
        <li className={step}>
          <span className={n}>1</span>
          <span>
            Run <code className={code}>{pull}</code>
            <CopyCommand
              text={pull}
              label="Copy pull command"
              announce={announce}
            />{" "}
            in your repository. It writes every draft into its file and keeps
            the file's comments.
          </span>
        </li>
        <li className={step}>
          <span className={n}>2</span>
          <span>
            {isNew
              ? "Or copy or download this draft, and save it as "
              : "Or copy or download this draft, and replace "}
            <code className={code}>{source}</code>
            {isNew ? " in your repository." : " in your repository with it."}
            {source.endsWith(".json") &&
              ` The download is YAML, named ${downloadName(source)}.`}
          </span>
        </li>
        <li className={step}>
          <span className={n}>3</span>
          <span>
            Commit, then run <code className={code}>{apply}</code>
            <CopyCommand
              text={apply}
              label="Copy command"
              announce={announce}
            />
            . The apply deploys it and clears this draft.
          </span>
        </li>
      </ol>
      {!isNew && (
        <p className="m-0 mt-8 text-12-5 text-status-warning">
          Copying or downloading replaces the file, so its comments are lost.{" "}
          <code className="font-mono">rules pull</code> keeps them.
        </p>
      )}
    </div>
  );
}

/** A command's own copy button, after its code (spec §7.3). */
function CopyCommand({
  text,
  label,
  announce,
}: {
  text: string;
  label: string;
  announce: Announce;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          announce("Copied");
        });
      }}
      className="focus-ring -my-4 ml-4 inline-flex size-copy items-center justify-center rounded-6 align-middle text-text-muted hover:text-text-primary"
    >
      <Icon name={copied ? "check" : "copy"} size={13} />
    </button>
  );
}
