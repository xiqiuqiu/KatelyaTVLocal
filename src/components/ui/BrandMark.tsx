export interface BrandMarkProps {
  className?: string;
}

export function BrandMark({ className = 'h-5 w-5' }: BrandMarkProps) {
  return (
    <svg
      aria-hidden='true'
      className={className}
      fill='none'
      focusable='false'
      viewBox='0 0 24 24'
      xmlns='http://www.w3.org/2000/svg'
    >
      <rect
        height='16'
        rx='3.5'
        stroke='currentColor'
        strokeWidth='1.75'
        width='19'
        x='2.5'
        y='4'
      />
      <rect
        fill='currentColor'
        height='2.5'
        opacity='0.72'
        rx='0.75'
        width='1.5'
        x='5.25'
        y='7.25'
      />
      <rect
        fill='currentColor'
        height='2.5'
        opacity='0.72'
        rx='0.75'
        width='1.5'
        x='5.25'
        y='14.25'
      />
      <rect
        fill='currentColor'
        height='2.5'
        opacity='0.72'
        rx='0.75'
        width='1.5'
        x='17.25'
        y='7.25'
      />
      <rect
        fill='currentColor'
        height='2.5'
        opacity='0.72'
        rx='0.75'
        width='1.5'
        x='17.25'
        y='14.25'
      />
      <path
        d='M9.95 8.85a.7.7 0 0 1 1.07-.6l4.48 2.95a.7.7 0 0 1 0 1.2l-4.48 2.95a.7.7 0 0 1-1.07-.6V8.85Z'
        fill='currentColor'
      />
    </svg>
  );
}

export default BrandMark;
