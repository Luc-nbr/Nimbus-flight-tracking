import { useState } from "react";
import { ImportLogbook } from "../../components/ImportLogbook";
import { Button } from "../../components/ui";
import { useAuth } from "../../lib/auth";
import { exportAll, toCsv } from "../../lib/dataio";
import { supabase } from "../../lib/supabase";
import { hasTracker, tracker } from "../../lib/tracker";
import type { Flight } from "../../lib/types";
import { Group, Msg, Row, Toggle } from "./controls";

const today = () => new Date().toISOString().slice(0, 10);

export function DataPane() {
  const { session } = useAuth();
  const userId = session?.user.id;
  const [tracks, setTracks] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  if (!userId) return null;

  const save = async (name: string, contents: string) => {
    const path = await tracker.saveTextFile(name, contents);
    setMsg(path === null ? null : { ok: true, text: hasTracker ? `Saved to ${path}` : `Downloaded ${name}` });
  };

  const exportJson = async () => {
    setMsg(null);
    try {
      const file = await exportAll(userId, { positions: tracks }, setBusy);
      setBusy("Saving…");
      await save(`kronos-flight-export-${today()}.json`, JSON.stringify(file));
    } catch (e) {
      setMsg({ ok: false, text: `Export failed: ${String(e)}` });
    } finally {
      setBusy(null);
    }
  };

  const exportCsv = async () => {
    setMsg(null);
    setBusy("Reading your flights…");
    try {
      const flights: Partial<Flight>[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase.from("flights").select("*").eq("user_id", userId).order("started_at").range(from, from + 999);
        if (error) throw new Error(error.message);
        flights.push(...((data ?? []) as Partial<Flight>[]));
        if (!data || data.length < 1000) break;
      }
      await save(`kronos-flight-logbook-${today()}.csv`, toCsv(flights));
    } catch (e) {
      setMsg({ ok: false, text: `Export failed: ${String(e)}` });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      <Group title="Export" description="Your data stays yours: take it with you or keep a backup.">
        <Row label="Everything (JSON)" hint="All your flights with their events and track, your profile and your preferences. It can be imported again, also into another account.">
          <Button variant="secondary" disabled={Boolean(busy)} onClick={() => void exportJson()}>
            Export
          </Button>
        </Row>
        <Row label="Include flight tracks" hint="Every recorded position (for the map and charts). Makes the file much larger.">
          <Toggle checked={tracks} onChange={setTracks} label="Include flight tracks" />
        </Row>
        <Row label="Logbook (CSV)" hint="One row per flight, for Excel, Numbers or Google Sheets.">
          <Button variant="secondary" disabled={Boolean(busy)} onClick={() => void exportCsv()}>
            Export
          </Button>
        </Row>
      </Group>

      <Group title="Import" description="Bring your flights along from another flight tracker, or put back a Kronos Flight export. Flights already in your logbook are skipped, so importing twice is safe.">
        <div className="py-3">
          <ImportLogbook />
        </div>
      </Group>

      {(busy || msg) && (
        <p className="px-1 text-[12px]" role="status">
          {busy ? <span className="text-muted">{busy}</span> : <Msg msg={msg} />}
        </p>
      )}
    </div>
  );
}
