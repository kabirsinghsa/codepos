import { ReactNode } from 'react';
import { Droplets } from 'lucide-react';
import ColorModeToggle from '@/components/ColorModeToggle';

/** Simple header + page frame for the customer-facing phone pages. */
export default function CustomerShell({ title, subtitle, logo, children }: { title: string; subtitle?: string; logo?: string; children: ReactNode }) {
  return (
    <div className="page-container">
      <header className="page-header">
        <div className="max-w-xl mx-auto px-4 flex items-center gap-3 h-14">
          {logo ? (
            <img src={logo} alt="" className="w-9 h-9 rounded-lg object-contain bg-white border border-border" />
          ) : (
            <div className="w-9 h-9 rounded-lg gradient-primary text-white flex items-center justify-center"><Droplets className="w-4 h-4" /></div>
          )}
          <div className="min-w-0 flex-1">
            <h1 className="text-[15px] font-semibold leading-tight truncate">{title}</h1>
            {subtitle && <p className="text-[11px] text-muted-foreground truncate">{subtitle}</p>}
          </div>
          <ColorModeToggle className="!p-2" />
        </div>
      </header>
      <main className="max-w-xl mx-auto px-4 py-5 space-y-4">{children}</main>
      <p className="text-center text-[11px] text-muted-foreground pb-6"><span className="ges-word"><b>GES</b> Code Controller</span></p>
    </div>
  );
}
