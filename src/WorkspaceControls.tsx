import type { ReactNode } from 'react';
import { Info } from 'lucide-react';
import { Tooltip } from './components/motion/tooltip';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './components/motion/select';

export function WorkspaceTip({ children, content }: { children: ReactNode; content: string }) {
  return <Tooltip content={content} className="workspace-tooltip" side="bottom">{children}</Tooltip>;
}

export function MetricHelp({ label, children }: { label: string; children: string }) {
  return <WorkspaceTip content={children}><button type="button" className="metric-help" aria-label={`About ${label.toLowerCase()}`}><Info size={13} aria-hidden="true" /></button></WorkspaceTip>;
}

export function WorkspaceSelect({ label, value, onValueChange, options, disabled = false, className = '' }: {
  label: string; value: string; onValueChange: (value: string) => void;
  options: { value: string; label: string }[]; disabled?: boolean; className?: string;
}) {
  return <Select value={value} onValueChange={onValueChange} disabled={disabled} className={`workspace-select ${className}`}>
    <SelectTrigger className="workspace-select-trigger"><span className="sr-only">{label}: </span><SelectValue /></SelectTrigger>
    <SelectContent className="workspace-select-content">{options.map(option => <SelectItem key={option.value} value={option.value} className="workspace-select-option">{option.label}</SelectItem>)}</SelectContent>
  </Select>;
}
