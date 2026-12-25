import { ASSISTANT_CITATION_MAX_COMMENT_LENGTH } from "@t3tools/contracts/assistantCitations";
import { useGT } from "gt-react";
import { MessagesSquareIcon, QuoteIcon, Volume2Icon } from "lucide-react";
import { Button } from "../ui/button";
import { use, type ComponentPropsWithRef, type MouseEventHandler, type Ref } from "react";
import { useClientSettings } from "../../hooks/useSettings";
import { HiddenThreadContext } from "./backgroundThread";

/**
 * Quote quick phrases (`onCitePhrase`) sit above Cite and quote the selection with the phrase as
 * its comment; Ctrl/Cmd+click also sends.
 */
export function AssistantSelectionMenu({
  ref,
  className = "fixed",
  onBlur,
  onKeyUp,
  citeButtonRef,
  tooLong,
  onCite,
  onAskInSideChat,
  onRead,
  onCitePhrase,
  dismiss,
}: Pick<ComponentPropsWithRef<"div">, "ref" | "className" | "onBlur" | "onKeyUp"> & {
  citeButtonRef?: Ref<HTMLButtonElement>;
  tooLong: boolean;
  onCite: MouseEventHandler<HTMLButtonElement> | undefined;
  onAskInSideChat: (() => void) | undefined;
  onRead?: (() => void) | undefined;
  onCitePhrase?: ((phrase: string, send: boolean) => void) | undefined;
  dismiss: () => void;
}) {
  const hiddenThread = use(HiddenThreadContext);
  const gt = useGT();
  const quickPhrases = useClientSettings((settings) => settings.citationQuickPhrases);
  return (
    <div
      ref={ref}
      onBlur={onBlur}
      onKeyUp={onKeyUp}
      role="toolbar"
      data-assistant-selection-menu=""
      tabIndex={-1}
      aria-label={gt`Selection actions`}
      className={`${className} z-50 flex flex-col gap-0.5 rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-lg`}
      onPointerDown={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          dismiss();
        }
      }}
    >
      <div className="flex flex-wrap gap-0.5">
        {onCite ? (
          <Button
            ref={citeButtonRef}
            type="button"
            size="sm"
            variant="ghost"
            disabled={tooLong}
            data-assistant-cite-action={hiddenThread ? undefined : tooLong ? "disabled" : "enabled"}
            aria-label={
              tooLong ? gt`Selection is too long to cite` : gt`Cite selection in composer`
            }
            onClick={onCite}
          >
            <QuoteIcon aria-hidden="true" />
            {tooLong
              ? gt`Shorten selection`
              : gt({ context: "verb, button that quotes the selected text" })`Cite`}
          </Button>
        ) : null}
        {onAskInSideChat ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={tooLong}
            onClick={onAskInSideChat}
          >
            <MessagesSquareIcon aria-hidden="true" />
            {gt`Ask in side chat`}
          </Button>
        ) : null}
        {onRead ? (
          <Button type="button" size="sm" variant="ghost" onClick={onRead}>
            <Volume2Icon aria-hidden="true" />
            {gt`Read from here`}
          </Button>
        ) : null}
      </div>
      {onCitePhrase && quickPhrases.length > 0 ? (
        // Above Cite on screen, after it for Tab: Cite stays the first stop from the selection.
        <div className="order-first flex flex-wrap gap-1">
          {quickPhrases.map((phrase) => (
            <Button
              key={phrase}
              data-quote-phrase
              type="button"
              size="xs"
              variant="outline"
              className="max-w-40"
              title={phrase}
              disabled={tooLong || phrase.length > ASSISTANT_CITATION_MAX_COMMENT_LENGTH}
              onClick={(event) => onCitePhrase(phrase, event.ctrlKey || event.metaKey)}
            >
              <span className="truncate">{phrase}</span>
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
