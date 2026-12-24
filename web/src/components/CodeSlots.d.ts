import React from 'react';

export interface CodeSlotsProps {
  length?: number;
  value?: string;
  onChange?: (code: string) => void;
  onComplete?: (code: string) => void;
  status?: 'idle' | 'success' | 'error';
  disabled?: boolean;
  autoFocus?: boolean;
  mask?: boolean;
  caret?: boolean;
  size?: number;
  gap?: number;
  radius?: number;
  accentColor?: string;
  inkColor?: string;
  slotColor?: string;
  digitColor?: string;
  dangerColor?: string;
  className?: string;
  'aria-label'?: string;
}

declare const CodeSlots: React.FC<CodeSlotsProps>;
export default CodeSlots;
