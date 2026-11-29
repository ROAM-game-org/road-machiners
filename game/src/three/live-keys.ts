import type { Stick } from "../phys/drive";
import { controlsSetting } from "../ui/camera-setting";

const STICK_CODES = new Set(["KeyW", "KeyA", "KeyS", "KeyD"]);

export class LiveKeys {
  private readonly held = new Set<string>();

  constructor(private readonly listening: (e: KeyboardEvent) => boolean) {
    window.addEventListener("keydown", (e) => {
      if (!this.steers(e) || !this.listening(e)) return;
      e.preventDefault();
      this.held.add(e.code);
    });
    window.addEventListener("keyup", (e) => this.held.delete(e.code));
    window.addEventListener("blur", () => this.held.clear());
  }

  anyHeld(): boolean {
    return this.held.size > 0;
  }

  steers(e: KeyboardEvent): boolean {
    return controlsSetting().mode() === "keys" && STICK_CODES.has(e.code);
  }

  stick(): Stick | null {
    if (controlsSetting().mode() !== "keys") return null;
    return { throttle: this.held.has("KeyS") ? -1 : this.axis("KeyW", "KeyS"), steer: this.axis("KeyD", "KeyA") };
  }

  private axis(plus: string, minus: string): -1 | 0 | 1 {
    if (this.held.has(plus) === this.held.has(minus)) return 0;
    return this.held.has(plus) ? 1 : -1;
  }
}
