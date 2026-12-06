'use client';

import * as React from 'react';

export function MenuMorph() {
  const [open, setOpen] = React.useState(false);
  React.useEffect(() => {
    const timer = window.setInterval(() => setOpen((value) => !value), 1100);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="mo" role="img" aria-label="三条线收拢成叉叉">
      <div className="mo--morph" data-open={open}>
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}

export default MenuMorph;
