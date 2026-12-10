import { Gamepad2 } from "lucide-react";

import { cn } from "@/lib/utils";

const SIZE = {
  sm: "size-5 rounded",
  md: "size-8 rounded-lg",
  lg: "size-10 rounded-xl",
} as const;

/**
 * Ícone do jogo (tirado do exe pelo app desktop, PNG data URL). Sem ícone
 * (modo demonstração, jogo antigo sem o exe), um controle no lugar.
 */
export function GameIcon({
  src,
  size = "md",
  className,
}: {
  src?: string | null;
  size?: keyof typeof SIZE;
  className?: string;
}) {
  if (src?.startsWith("data:image/")) {
    return (
      <img
        src={src}
        alt=""
        aria-hidden
        draggable={false}
        className={cn("shrink-0 object-contain", SIZE[size], className)}
      />
    );
  }
  return (
    <span
      aria-hidden
      className={cn(
        "grid shrink-0 place-items-center bg-primary/10 text-primary",
        SIZE[size],
        className,
      )}
    >
      <Gamepad2 className={size === "sm" ? "size-3.5" : "size-1/2"} />
    </span>
  );
}
