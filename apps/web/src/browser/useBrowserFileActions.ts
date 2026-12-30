import { mediaFileReference } from "@t3tools/client-runtime/media-reference";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthFilesystemReadScope,
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
} from "@t3tools/contracts/auth";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import { msg, useMessages } from "gt-react";

import { resolveAssetUrl } from "~/assets/assetUrls";
import { isPreviewAvailableFor } from "~/browser/previewRuntime";
import { openUrlInPreview } from "~/browser/openFileInPreview";
import { toastManager } from "~/components/ui/toast";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { readLocalApi } from "~/localApi";
import { useRemoteOpenResolution } from "~/remoteOpen";
import { assetEnvironment } from "~/state/assets";
import { previewEnvironment } from "~/state/preview";
import { readEnvironmentScope, useEnvironmentScope, usePreparedConnection } from "~/state/session";
import { shellEnvironment } from "~/state/shell";
import { useAtomCommand } from "~/state/use-atom-command";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";

export const isHtmlFile = (path: string): boolean =>
  /\.html?$/i.test(path.split(/[?#]/, 1)[0] ?? "");

/** Browser URLs use the environment's asset service so sibling CSS, images and scripts still load. */
export function useBrowserFileActions(
  environmentId: EnvironmentId | null,
  workspaceRoot: string | undefined,
  threadRef?: ScopedThreadRef,
) {
  const m = useMessages();
  const connection = usePreparedConnection(environmentId);
  const canReadFiles = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canOperateHost = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canOperatePreview = useEnvironmentScope(environmentId, AuthPreviewOperateScope);
  const remoteOpen = useRemoteOpenResolution(environmentId);
  const createUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const openInEditor = useAtomCommand(shellEnvironment.openInEditor, { reportFailure: false });
  const canOpen =
    canReadFiles &&
    environmentId !== null &&
    connection._tag === "Some" &&
    (threadRef !== undefined || workspaceRoot !== undefined);
  const canOpenIntegrated =
    canOpen &&
    threadRef !== undefined &&
    canOperatePreview &&
    isPreviewAvailableFor(threadRef.environmentId);

  const getUrl = async (filePath: string) => {
    if (
      !canOpen ||
      environmentId === null ||
      !readEnvironmentScope(environmentId, AuthFilesystemReadScope)
    ) {
      throw new Error(m(msg("Environment is not connected or file access is unavailable.")));
    }
    const absolutePath = workspaceRoot ? resolvePathLinkTarget(filePath, workspaceRoot) : filePath;
    const insideWorkspace =
      mediaFileReference(absolutePath, workspaceRoot).relativePath !== undefined;
    if (!threadRef && workspaceRoot === undefined)
      throw new Error(m(msg("Workspace is unavailable.")));
    const resource = threadRef
      ? {
          _tag: insideWorkspace ? ("workspace-file" as const) : ("media-file" as const),
          threadId: threadRef.threadId,
          path: absolutePath,
        }
      : { _tag: "draft-workspace-file" as const, cwd: workspaceRoot ?? "", path: absolutePath };
    const result = await createUrl({ environmentId, input: { resource } });
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    const url = resolveAssetUrl(connection.value.httpBaseUrl, result.value.relativeUrl);
    if (url === null || !/^https?:\/\//i.test(url))
      throw new Error(m(msg("The environment returned an invalid browser URL.")));
    return url;
  };

  const activate = async (filePath: string, action: "integrated" | "external" | "copy") => {
    let tab: Window | null = null;
    try {
      if (
        !canOpen ||
        environmentId === null ||
        !readEnvironmentScope(environmentId, AuthFilesystemReadScope)
      ) {
        throw new Error(m(msg("File access is unavailable.")));
      }
      const openLocal =
        action === "external" &&
        workspaceRoot !== undefined &&
        canOperateHost &&
        remoteOpen.isResolved &&
        remoteOpen.state.mode === "local-exec" &&
        readEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
      // A local file opens through the host's default app, so it needs no browser tab.
      // Reserve a tab during the gesture, before asynchronous URL signing loses user activation.
      if (action === "external" && !openLocal && !window.desktopBridge) {
        tab = window.open("about:blank", "_blank");
        if (tab) tab.opener = null;
      }
      if (action === "integrated" && !canOpenIntegrated)
        throw new Error(m(msg("The T3 browser is unavailable.")));
      if (action === "external" && !openLocal && !window.desktopBridge && !tab)
        throw new Error(m(msg("Allow pop-ups to open this file in a browser tab.")));
      if (openLocal) {
        const result = await openInEditor({
          environmentId,
          input: {
            cwd: resolvePathLinkTarget(filePath, workspaceRoot),
            editor: "file-manager",
            reveal: false,
          },
        });
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
        return;
      }
      const url = await getUrl(filePath);
      if (
        !readEnvironmentScope(environmentId, AuthFilesystemReadScope) ||
        (action === "integrated" && !readEnvironmentScope(environmentId, AuthPreviewOperateScope))
      ) {
        throw new Error(m(msg("File access is unavailable.")));
      }
      if (tab?.closed) return;
      if (action === "copy") {
        await writeTextToClipboard(url);
        toastManager.add({ type: "success", title: m(msg("Browser URL copied")) });
      } else if (action === "external") {
        if (tab) tab.location.replace(url);
        else {
          const api = readLocalApi();
          if (!api) throw new Error(m(msg("Unable to open browser.")));
          await api.shell.openExternal(url);
        }
      } else if (threadRef) {
        const result = await openUrlInPreview({ threadRef, url, openPreview });
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
      }
    } catch (error) {
      tab?.close();
      toastManager.add({
        type: "error",
        title:
          action === "copy"
            ? m(msg("Unable to copy browser URL"))
            : m(msg("Unable to open HTML file")),
        description: error instanceof Error ? error.message : m(msg("An error occurred.")),
      });
    }
  };
  return { canOpen, canOpenIntegrated, activate };
}
