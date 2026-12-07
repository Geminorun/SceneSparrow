import { useEffect, useId, useRef, useState } from "react";
import type en from "../locales/en.json";
import { useCommandMenu } from "../ui/use-command-menu";
import type { AgentCatalog } from "./catalog";
import { AgentProviderIcon } from "./AgentProviderIcon";

// Claudian's compact chip and provider/model layout; see THIRD_PARTY_NOTICES.md.
export function AgentModelPicker({
  catalog,
  disabled = false,
  workspaceOnly = false,
  choice,
  change,
  t,
}: {
  catalog: AgentCatalog;
  disabled?: boolean;
  workspaceOnly?: boolean;
  choice: { engineId: string; modelId: string };
  change: (choice: { engineId: string; modelId: string }) => void;
  t: typeof en;
}) {
  const [open, setOpen] = useState(false);
  const [provider, setProvider] = useState(choice.engineId);
  const root = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const focusLast = useRef(false);
  const id = useId();
  const menu = useCommandMenu(root, open, setOpen);
  const providers = [
    ...catalog.engines,
    ...(!workspaceOnly
      ? [
          {
            id: "direct-api",
            label: t.markdownAiWriting,
            available: true,
            models: [{ id: "global-text-default", label: t.aiDefaultModels }],
          },
        ]
      : []),
  ];
  const selected = providers.find((item) => item.id === choice.engineId);
  const selectedModel = selected?.models.find(
    (item) => item.id === choice.modelId,
  );
  const label = selectedModel?.label.startsWith(`${selected?.label} `)
    ? selectedModel.label.slice(selected!.label.length + 1)
    : (selectedModel?.label ?? t.agentNoModels);
  const browsed = providers.find((item) => item.id === provider);
  const hasSelection =
    provider === choice.engineId &&
    browsed?.models.some((item) => item.id === choice.modelId);
  useEffect(() => {
    if (!open || disabled) return;
    const options =
      popup.current?.querySelectorAll<HTMLButtonElement>('[role="option"]');
    const checked = popup.current?.querySelector<HTMLButtonElement>(
      '[role="option"][aria-selected="true"]',
    );
    const target = focusLast.current
      ? options?.[options.length - 1]
      : (checked ?? options?.[0]);
    (target ?? popup.current)?.focus();
  }, [open]);
  function show(last = false) {
    if (disabled) return;
    setProvider(choice.engineId);
    focusLast.current = last;
    menu.setOpen(true);
  }
  return (
    <div
      ref={root}
      className="agent-model-anchor"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget))
          menu.setOpen(false);
      }}
    >
      <button
        ref={trigger}
        disabled={disabled}
        className="quiet-button agent-model-trigger"
        aria-label={t.agentProviderModel}
        title={`${selected?.label ?? choice.engineId} · ${selectedModel?.label ?? t.agentNoModels}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={id}
        data-engine-id={choice.engineId}
        data-model-id={choice.modelId}
        onClick={() => (open ? menu.setOpen(false) : show())}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            show(event.key === "ArrowUp");
          }
        }}
      >
        <AgentProviderIcon provider={choice.engineId} />
        <span>{label}</span>
        <svg
          aria-hidden="true"
          width="12"
          height="12"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
        >
          <path d="m4 6 4 4 4-4" />
        </svg>
      </button>
      {open && (
        <div
          ref={popup}
          id={id}
          role="dialog"
          aria-label={t.agentProviderModel}
          tabIndex={-1}
          className="agent-model-menu"
          onKeyDown={(event) => {
            const target = event.target as HTMLElement;
            const group = target.closest('[role="tablist"], [role="listbox"]');
            const items = Array.from(
              (
                group ?? event.currentTarget
              ).querySelectorAll<HTMLButtonElement>("button:not(:disabled)"),
            );
            const index = items.indexOf(target as HTMLButtonElement);
            if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
              event.preventDefault();
              const role =
                group?.getAttribute("role") === "tablist" ? "option" : "tab";
              const next =
                popup.current?.querySelector<HTMLElement>(
                  `[role="${role}"][aria-selected="true"]`,
                ) ??
                popup.current?.querySelector<HTMLElement>(`[role="${role}"]`);
              next?.focus();
            } else if (
              ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) &&
              items.length
            ) {
              event.preventDefault();
              const next =
                event.key === "Home"
                  ? 0
                  : event.key === "End"
                    ? items.length - 1
                    : (index +
                        (event.key === "ArrowUp" ? -1 : 1) +
                        items.length) %
                      items.length;
              items[next]?.focus();
            }
          }}
        >
          <div
            role="tablist"
            aria-label={t.agentProvider}
            aria-orientation="vertical"
            className="agent-model-providers"
          >
            {providers.map((item) => (
              <button
                key={item.id}
                data-engine-id={item.id}
                role="tab"
                aria-label={item.label}
                aria-selected={provider === item.id}
                aria-controls={`${id}-models`}
                tabIndex={provider === item.id ? 0 : -1}
                title={
                  item.available
                    ? item.label
                    : `${item.label} · ${t.agentUnavailableChoice}`
                }
                onClick={() => setProvider(item.id)}
              >
                <AgentProviderIcon provider={item.id} />
                <span>{item.label}</span>
                {!item.available && (
                  <span
                    className="agent-provider-unavailable"
                    aria-hidden="true"
                  >
                    ·
                  </span>
                )}
              </button>
            ))}
          </div>
          <section className="agent-model-options">
            <p id={`${id}-label`}>{browsed?.label ?? provider}</p>
            {!browsed?.available && (
              <p className="muted">{t.agentUnavailableChoice}</p>
            )}
            <div
              id={`${id}-models`}
              role="listbox"
              aria-labelledby={`${id}-label`}
            >
              {browsed?.models.length ? (
                browsed.models.map((item, index) => {
                  const checked =
                    provider === choice.engineId && item.id === choice.modelId;
                  return (
                    <button
                      key={item.id}
                      role="option"
                      aria-selected={checked}
                      tabIndex={
                        checked || (!hasSelection && index === 0) ? 0 : -1
                      }
                      title={item.id}
                      onClick={() => {
                        change({ engineId: provider, modelId: item.id });
                        menu.setOpen(false);
                        trigger.current?.focus();
                      }}
                    >
                      <span>{item.label}</span>
                      {checked && <span aria-hidden="true">✓</span>}
                    </button>
                  );
                })
              ) : (
                <p className="muted" role="status">
                  {t.agentNoModels}
                </p>
              )}
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
