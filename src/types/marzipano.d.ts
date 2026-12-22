declare module "marzipano" {
  export interface TextureStore {
    addEventListener(event: "textureLoad" | "textureError", listener: () => void): void;
    removeEventListener(event: "textureLoad" | "textureError", listener: () => void): void;
  }

  export class Viewer {
    constructor(element: HTMLElement, options?: Record<string, unknown>);
    createScene(options: Record<string, unknown>): {
      layer(): { textureStore(): TextureStore };
      switchTo(options?: { transitionDuration?: number }): void;
    };
    updateSize(): void;
    destroy(): void;
  }

  export class ImageUrlSource {
    static fromString(url: string): ImageUrlSource;
  }

  export class EquirectGeometry {
    constructor(levels: Array<{ width: number }>);
  }

  export class RectilinearView {
    constructor(parameters?: Record<string, number>, limiter?: unknown);
    parameters(): { yaw: number; pitch: number; fov: number };
    offsetYaw(radians: number): void;
    offsetPitch(radians: number): void;
    offsetFov(radians: number): void;
    setParameters(parameters: { yaw: number; pitch: number; fov: number }): void;
    static limit: { traditional(maxResolution: number, maxVerticalFov: number): unknown };
  }
}
