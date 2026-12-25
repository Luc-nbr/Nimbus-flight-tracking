import { useState } from "react";
import { askConfirm } from "../../components/ConfirmDialog";
import { Button } from "../../components/ui";
import { TIME_SLOTS, slotAt } from "../../lib/omroep/phases";
import { DEFAULT_PROFILE, FAMILIES, FAMILY_GROUPS, completeness, familyOf, profileFor, type PaAircraft, type PaProfile } from "../../lib/omroep/profiles";
import { activeProfile, chooseProfile, createProfile, deleteProfile, editProfile, localTime, setAuto, setClock, soundsOnlyIn, type OmroepConfig, type OmroepState } from "../../lib/omroep/store";
import { useTick } from "../../lib/useTick";
import { Group, Row, Segmented, StatusPill, Toggle } from "../settings/controls";
import { UploadIcon, smallSelect } from "./controls";

type Info = Pick<PaProfile, "name" | "airline" | "airlineName" | "types">;

/** Name, airline and aircraft of a profile. */
function ProfileForm({ start, isNew, onDone, onCancel }: { start: Info; isNew: boolean; onDone: (info: Info, copy: boolean) => void; onCancel: () => void }) {
  const [name, setName] = useState(start.name);
  const [airlineName, setAirlineName] = useState(start.airlineName);
  const [airline, setAirline] = useState(start.airline);
  const [types, setTypes] = useState(start.types);
  const [copy, setCopy] = useState<"copy" | "empty">("copy");
  const info: Info = { name: name.trim(), airlineName: airlineName.trim(), airline: airline.trim().toUpperCase(), types };
  return (
    <form
      className="space-y-3 py-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (info.name) onDone(info, copy === "copy");
      }}
    >
      <div className="flex flex-wrap gap-2">
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Name, like ‘Transavia Boeing 737’" className={`${smallSelect} min-w-[220px] flex-1 py-2`} aria-label="Name of the profile" />
        <input value={airlineName} onChange={(e) => setAirlineName(e.target.value)} maxLength={60} placeholder="Airline, like Transavia" className={`${smallSelect} w-44 py-2`} aria-label="Airline name" />
        <input value={airline} onChange={(e) => setAirline(e.target.value.toUpperCase().replace(/[^A-Z]/g, ""))} maxLength={3} placeholder="ICAO (TRA)" className={`${smallSelect} w-28 py-2`} aria-label="Airline ICAO code" />
      </div>
      <div className="space-y-1.5">
        <div className="text-[12px] text-text">Aircraft</div>
        {FAMILY_GROUPS.map((g) => (
          <div key={g} className="flex flex-wrap items-center gap-1">
            <span className="w-16 shrink-0 text-[11.5px] text-muted">{g}</span>
            {FAMILIES.filter((f) => f.group === g).map((f) => {
              const on = types.includes(f.id);
              return (
                <button
                  key={f.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setTypes(on ? types.filter((t) => t !== f.id) : [...types, f.id])}
                  className={`max-w-full truncate rounded-full px-2.5 py-0.5 text-[11.5px] ${on ? "bg-solid text-solid-ink" : "bg-panel-3 text-muted hover:text-text"}`}
                  title={f.types.join(", ")}
                >
                  {f.label}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <p className="text-[11.5px] text-muted">The profile is picked by itself when this airline and aircraft are in the simulator. Leave the airline or the aircraft empty for “any”.</p>
      <div className="flex flex-wrap items-center justify-between gap-3">
        {isNew ? (
          <Segmented<"copy" | "empty">
            label="Start with"
            value={copy}
            options={[
              ["copy", "Copy this profile"],
              ["empty", "Start empty"],
            ]}
            onChange={setCopy}
          />
        ) : (
          <span />
        )}
        <div className="flex gap-2">
          <Button variant="ghost" onClick={onCancel}>
            Cancel
          </Button>
          <Button type="submit" disabled={!info.name}>
            {isNew ? "Create" : "Save"}
          </Button>
        </div>
      </div>
    </form>
  );
}

const aircraftLabel = (a: PaAircraft) => [a.airlineName ?? a.airline, a.type ?? a.title].filter(Boolean).join(" ");

/** Which profile plays, for which aircraft, and by whose clock. */
export function ProfileBar({ st, c, onShare }: { st: OmroepState; c: OmroepConfig; onShare: () => void }) {
  useTick(20_000);
  const [form, setForm] = useState<"new" | "edit" | null>(null);
  const p = activeProfile(c);
  const own = p.id !== DEFAULT_PROFILE;
  const done = completeness(p);
  const a = st.aircraft;
  const time = localTime();
  const slot = TIME_SLOTS.find((t) => t.id === slotAt(time.seconds))!;
  const clock = `${String(Math.floor(time.seconds / 3600) % 24).padStart(2, "0")}:${String(Math.floor(time.seconds / 60) % 60).padStart(2, "0")}`;
  const link = "rounded-full bg-panel-3 px-3 py-1 text-[12px] text-text hover:bg-panel-2";

  const remove = async () => {
    const sounds = soundsOnlyIn(p.id).length;
    const ok = await askConfirm({
      title: `Delete the profile “${p.name}”?`,
      message: sounds ? `The ${sounds} sounds that came with it are deleted too. Your own sounds stay in the library.` : "Its sounds stay in the library.",
      confirm: "Delete",
      danger: true,
    });
    if (ok) await deleteProfile(p.id);
  };

  return (
    <Group
      title="Profile"
      description="A complete set of announcements for an airline and its aircraft."
      action={
        <div className="flex shrink-0 gap-1.5">
          <button className={link} onClick={() => setForm(form === "new" ? null : "new")}>
            New profile
          </button>
          <button className={`${link} inline-flex items-center gap-1.5`} onClick={onShare}>
            <UploadIcon size={12} /> Share or find
          </button>
        </div>
      }
    >
      <Row
        label={
          <select value={p.id} onChange={(e) => chooseProfile(e.target.value)} className={`${smallSelect} max-w-[320px] py-1.5 text-[13px]`} aria-label="Profile">
            {c.profiles.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        }
        hint={own ? profileFor(p) || "Any airline and aircraft" : "Plays when no other profile fits the aircraft."}
      >
        <div className="flex flex-wrap items-center gap-2">
          <StatusPill tone={done.complete ? "good" : "muted"}>{done.complete ? "Complete" : `${done.filled} of ${done.total} filled`}</StatusPill>
          {own && (
            <>
              <button className={link} onClick={() => setForm(form === "edit" ? null : "edit")}>
                Edit
              </button>
              <button className="rounded-full px-2 py-1 text-[12px] text-muted hover:text-bad" onClick={() => void remove()}>
                Delete
              </button>
            </>
          )}
        </div>
      </Row>
      {form && (
        <ProfileForm
          key={`${form}-${p.id}`}
          isNew={form === "new"}
          start={form === "edit" ? p : { name: "", airline: a?.airline ?? "", airlineName: "", types: familyOf(a?.type) ? [familyOf(a?.type)!.id] : [] }}
          onCancel={() => setForm(null)}
          onDone={(info, copy) => {
            if (form === "new") createProfile(info, copy);
            else editProfile(p.id, info);
            setForm(null);
          }}
        />
      )}
      <Row label="Follow the aircraft" hint={a ? `${aircraftLabel(a)} is in the simulator. Another aircraft brings its own profile, or the default one.` : "Pick the profile of the aircraft in the simulator, or the default one."}>
        <Toggle checked={c.auto.profile} onChange={(v) => setAuto({ profile: v })} label="Follow the aircraft" />
      </Row>
      <Row
        label="Local time"
        hint={`${clock} ${time.source === "sim" ? "at the aircraft" : "on this computer"}: the ${slot.label.toLowerCase()} announcements play.${c.clock === "sim" && time.source === "computer" ? " The simulator's time is used once it is connected." : ""}`}
      >
        <Segmented<OmroepConfig["clock"]>
          label="Local time of"
          value={c.clock}
          options={[
            ["sim", "Simulator"],
            ["computer", "This computer"],
          ]}
          onChange={setClock}
        />
      </Row>
    </Group>
  );
}
