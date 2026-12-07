import { useState } from 'react';
import { Moon, Sun } from 'lucide-react';
import { getColorMode, setColorMode, type ColorMode } from '@/lib/colorMode';

/** Light / dark switch. Remembers the choice on this device. */
export default function ColorModeToggle({ className = '' }: { className?: string }) {
  const [mode, setMode] = useState<ColorMode>(() => getColorMode());
  const next = mode === 'dark' ? 'light' : 'dark';
  return (
    <button
      type="button"
      onClick={() => { setColorMode(next); setMode(next); }}
      title={mode === 'dark' ? 'Light mode' : 'Dark mode'}
      aria-label={mode === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
      className={`p-2.5 rounded-lg bg-secondary border border-border text-foreground hover:bg-accent transition-colors ${className}`}
    >
      {mode === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
    </button>
  );
}
