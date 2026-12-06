'use client';

import * as React from 'react';

export function CardFan() {
  const [open, setOpen] = React.useState(true);
  React.useEffect(() => {
    const timer = window.setInterval(() => setOpen((value) => !value), 1200);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <div className="mo" role="img" aria-label="五张卡片扇形摊开再收拢">
      <div className="mo--fan" data-open={open}>
        <i />
        <i />
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}

export default CardFan;
