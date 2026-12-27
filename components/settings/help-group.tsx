'use client';

import { useState } from 'react';
import { BugReportModal } from '../bug-report-modal';
import { BugIcon } from '../icons';
import { MenuRowFrame, RowChevron } from '../menu-row';

export function HelpGroup() {
  const [reporting, setReporting] = useState(false);
  return (
    <div className="mt-5 border-t border-bone/15">
      <MenuRowFrame id="bug" glyph={<BugIcon />} glyphClass="text-bone" label="Report a bug" value="Tell us what went wrong" onClick={() => setReporting(true)} />
      <MenuRowFrame id="privacy" glyph="§" glyphClass="text-bone" label="Privacy Policy" href="/privacy" trailing={<RowChevron />} />
      {reporting && <BugReportModal onClose={() => setReporting(false)} />}
    </div>
  );
}
