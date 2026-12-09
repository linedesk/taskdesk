// Settings › Behavior on a server, admins: "Speech to text on this server". Install local dictation asks root (through
// a path unit, server/serverdictation.ts and scripts/server/dictation.sh) to build whisper.cpp, download its model and
// turn it on, since sudo does not work in agent sessions or the embedded terminal. Shows the last run like the server
// updates; looks again every 5 s while it runs, and tells the mic to ask again once it is done.
import { useCallback, useEffect, useState } from "react";
import { api, type ServerDictationState } from "./api.ts";
import { useT } from "./i18n.ts";
import { SetGroup, SetRow } from "./Settings.tsx";
import { Badge, Button } from "./ui.tsx";
import { VOICE_SETTING } from "./Voice.tsx";

/** Before the root side is set up (a server from before it): the one root command. */
const DICTATION_COMMAND = "sudo /opt/taskdesk-deploy/scripts/server/dictation.sh install"; // i18n-ignore: a command

export function ServerDictation({ flash }: { flash: (text: string) => void }) {
  const tr = useT();
  const [s, setS] = useState<ServerDictationState | null>(null);
  const load = useCallback(() => {
    api.serverDictation().then(setS).catch(() => setS(null));
  }, []);
  useEffect(load, [load]);
  const busy = !!s && (s.pending || s.state === "running");
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(load, 5_000);
    return () => clearInterval(t);
  }, [busy, load]);
  // Done: the mic and the caps ask again (web/Voice.tsx), so the mic shows without a reload.
  const doneAt = s?.state === "done" ? s.at : undefined;
  useEffect(() => {
    if (!doneAt) return;
    window.dispatchEvent(new Event(VOICE_SETTING));
    window.dispatchEvent(new Event("taskdesk:connected"));
  }, [doneAt]);
  if (!s?.admin) return null;
  const install = () =>
    api
      .serverDictationInstall()
      .then((r) => {
        setS(r);
        flash(tr("Installing local speech to text: a few minutes."));
      })
      .catch((e) => flash((e as Error).message));
  const badge = busy
    ? { tone: "now" as const, text: tr("Installing…") }
    : s.local
      ? { tone: "ok" as const, text: tr("Works") }
      : s.state === "failed"
        ? { tone: "bad" as const, text: tr("Install failed") }
        : s.off
          ? { tone: "warn" as const, text: tr("Turned off") }
          : { tone: "neutral" as const, text: tr("Not installed") };
  return (
    <SetGroup title={tr("Speech to text on this server")}>
      <SetRow label={tr("Local speech to text")} tip={s.message ?? tr("whisper.cpp on this server: the mic works in every app without a key; about 600 MB on disk")}>
        <Badge tone={badge.tone}>{badge.text}</Badge>
      </SetRow>
      {s.state === "failed" && s.message && !busy && <SetRow label={tr("Why")}>{s.message}</SetRow>}
      {!s.local && (
        <SetRow label={tr("Install on this server")} tip={tr("Builds whisper.cpp and downloads its model as root (a few minutes); if speech to text was turned off here, Taskdesk restarts once and working tasks resume")}>
          {s.installed ? (
            <Button size="sm" variant={s.state === "failed" ? "outline" : "primary"} disabled={busy} onClick={() => void install()}>
              {busy ? tr("Installing…") : s.state === "failed" ? tr("Try again") : tr("Install")}
            </Button>
          ) : (
            <code>{DICTATION_COMMAND}</code>
          )}
        </SetRow>
      )}
    </SetGroup>
  );
}
