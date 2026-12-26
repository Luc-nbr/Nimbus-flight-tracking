import { useRef, useState, type ReactNode } from "react";
import { Button } from "../../components/ui";
import { ALLOWED_EXT } from "../../lib/omroep/store";
import { UploadIcon } from "./controls";

/** Drop audio files here, or choose them; `children` are extra buttons. */
export function DropFiles({ title, hint, onFiles, children }: { title: string; hint: string; onFiles: (files: File[]) => void; children?: ReactNode }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        onFiles([...e.dataTransfer.files]);
      }}
      className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-dashed p-4 transition-colors ${over ? "border-solid bg-panel-2" : "border-line"}`}
    >
      <div>
        <div className="text-body text-text">{title}</div>
        <div className="text-[11.5px] text-muted">{hint}</div>
      </div>
      <div className="flex gap-2">
        {children}
        <Button onClick={() => input.current?.click()}>
          <UploadIcon size={14} /> Add files
        </Button>
      </div>
      <input
        ref={input}
        type="file"
        multiple
        accept={ALLOWED_EXT.map((e) => `.${e}`).join(",")}
        className="hidden"
        onChange={(e) => {
          onFiles([...(e.target.files ?? [])]);
          e.target.value = "";
        }}
      />
    </div>
  );
}
