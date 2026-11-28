import { cn } from "cn"
import { Loader2Icon } from "lucide-react"
import { useImperativeHandle, useLayoutEffect, useRef } from "react"
import { AppIcon } from "../AppIcon"

function Spinner({ className, ref, ...props }: React.ComponentProps<"svg">) {
  const icon = useRef<SVGSVGElement>(null)
  useImperativeHandle(ref, () => icon.current!, [])
  useLayoutEffect(() => {
    // Each loading stage mounts its own icon. Keep their rotation on the document timeline.
    const spin = icon.current?.getAnimations?.().find(animation => "animationName" in animation && animation.animationName === "spin")
    if (spin) spin.startTime = 0
  }, [])

  return (
    <AppIcon ref={icon} icon={Loader2Icon} data-slot="spinner" role="status" aria-label="Loading" className={cn("size-4 shrink-0 motion-safe:animate-spin", className)} {...props} />
  )
}

export { Spinner }
