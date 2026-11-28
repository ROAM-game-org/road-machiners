import type { Stick } from "../phys/drive";

const STICK_CODES = new Set(["KeyW", "KeyA", "KeyS", "KeyD"]);

export class LiveKeys {
  private readonly held = new Set<string>();

  constructor(private readonly listening: (e: KeyboardEvent) => boolean) {
    window.addEventListener("keydown", (e) => {
      if (!STICK_CODES.has(e.code) || !this.listening(e)) return;
      e.preventDefault();
      this.held.add(e.code);
    });
    window.addEventListener("keyup", (e) => this.held.delete(e.code));
    window.addEventListener("blur", () => this.held.clear());
  }

  anyHeld(): boolean {
    return this.held.size > 0;
  }

  stick(): Stick {
    return { throttle: this.held.has("KeyS") ? -1 : this.axis("KeyW", "KeyS"), steer: this.axis("KeyD", "KeyA") };
  }

  private axis(plus: string, minus: string): -1 | 0 | 1 {
    if (this.held.has(plus) === this.held.has(minus)) return 0;
    return this.held.has(plus) ? 1 : -1;
  }
}
