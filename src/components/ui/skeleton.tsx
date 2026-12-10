import { cn } from "@/lib/utils";

/**
 * Bloco de esqueleto com brilho passando (classe skeleton-shimmer em styles.css).
 * `delay` (ms) escalona o brilho entre linhas; com "reduzir animações" fica parado.
 */
function Skeleton({
  className,
  delay,
  style,
  ...props
}: React.HTMLAttributes<HTMLDivElement> & { delay?: number }) {
  return (
    <div
      className={cn("skeleton-shimmer rounded-md bg-primary/10", className)}
      style={delay ? { ...style, ["--shimmer-delay" as string]: `${delay}ms` } : style}
      {...props}
    />
  );
}

export { Skeleton };
