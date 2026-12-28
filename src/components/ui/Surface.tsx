import type { ComponentPropsWithoutRef, ElementType, ReactNode } from 'react';
import { twMerge } from 'tailwind-merge';

type SurfaceProps<T extends ElementType = 'div'> = {
  as?: T;
  children: ReactNode;
  className?: string;
  variant?: 'plain' | 'raised' | 'frosted';
} & Omit<ComponentPropsWithoutRef<T>, 'as' | 'children' | 'className'>;

const variantClassNames: Record<
  NonNullable<SurfaceProps['variant']>,
  string
> = {
  plain: 'ui-glass-subtle',
  raised: 'ui-glass',
  frosted: 'ui-glass-strong',
};

export default function Surface<T extends ElementType = 'div'>({
  as,
  children,
  className = '',
  variant = 'raised',
  ...rest
}: SurfaceProps<T>) {
  const Component = (as || 'div') as ElementType;

  return (
    <Component
      {...rest}
      className={twMerge(
        'rounded-ui-md',
        variantClassNames[variant],
        className
      )}
    >
      {children}
    </Component>
  );
}
