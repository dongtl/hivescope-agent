import { tr, useLocale, getLocale, systemText, formatClock } from "../i18n";
import { useRef, type ReactNode } from 'react';
import { ArrowUp, Paperclip, Square, FolderOpen, FilePlus2 } from 'lucide-react';
export function Composer({ text, onText, onSend, onFiles, busy, onStop, disabled, locked = false, onLocal,permissions }: {
    permissions?:ReactNode;
    text: string;
    onText: (text: string) => void;
    onSend: () => void;
    onFiles: (files: FileList) => void;
    busy: boolean;
    onStop: () => void;
    disabled: boolean;
    locked?: boolean;
    onLocal?: (kind: 'file' | 'project') => void;
}) {
    useLocale();
    const input = useRef<HTMLInputElement>(null), composing = useRef(false);
    return <div className="hs-composer" onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); if (!locked)
        onFiles(event.dataTransfer.files); }}>
    <textarea aria-label={tr("Message the main assistant")} placeholder={tr("Discuss an idea, add sources, or ask the swarm to work\u2026")} value={text} maxLength={16000} onChange={event => onText(event.target.value)} onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && !composing.current) {
        event.preventDefault();
        if (!disabled)
            onSend();
    } }}/>
    <div className="hs-composer-tools"><input data-upload-input ref={input} type="file" multiple aria-label={tr("Upload files")} hidden disabled={locked} onChange={event => { if (event.target.files && !locked)
        onFiles(event.target.files); event.target.value = ''; }}/><button className="hs-quiet" disabled={locked} onClick={() => input.current?.click()} title={tr("Add sources")}><Paperclip size={17}/>{tr("Add sources")}</button>{onLocal && <><button className="hs-quiet hs-local-action" disabled={locked} onClick={() => onLocal('file')}><FilePlus2 size={15}/>{tr("Local files")}</button><button className="hs-quiet hs-local-action" disabled={locked} onClick={() => onLocal('project')}><FolderOpen size={15}/>{tr("Connect project")}</button></>}{permissions}<span>{tr("Shift + Enter for a new line")}</span>{busy ? <button className="hs-stop" onClick={onStop}><Square size={13}/>{tr("Stop reply")}</button> : <button aria-label={tr("Send message")} className="hs-send" disabled={disabled} onClick={onSend}><ArrowUp size={19}/></button>}</div>
  </div>;
}
