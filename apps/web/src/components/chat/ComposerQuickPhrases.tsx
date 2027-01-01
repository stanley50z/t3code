import { memo } from "react";

import { Button } from "../ui/button";

/** Inserts a saved phrase while keeping the composer's selection on pointer down. */
export const ComposerQuickPhrases = memo(function ComposerQuickPhrases({
  phrases,
  disabled,
  onInsert,
}: {
  phrases: ReadonlyArray<string>;
  disabled: boolean;
  onInsert: (phrase: string) => void;
}) {
  return (
    <div className="mb-2 flex flex-wrap gap-1.5" data-composer-quick-phrases="true">
      {phrases.map((phrase) => (
        <Button
          key={phrase}
          type="button"
          variant="glass"
          size="xs"
          className="max-w-64"
          title={phrase}
          disabled={disabled}
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => onInsert(phrase)}
        >
          <span className="truncate">{phrase}</span>
        </Button>
      ))}
    </div>
  );
});
