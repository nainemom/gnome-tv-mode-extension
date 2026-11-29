/**
 * Fades an actor out downwards: fully shown above `start`, gone below
 * `end` (smoothly in between). Two implementations of the same shader, like
 * roundedCorners.ts: Shell.GLSLEffect up to GNOME 50, Clutter.ShaderEffect
 * since 51.
 */
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';

const DECLARATIONS = `
uniform float height;
uniform float fade_start;
uniform float fade_end;
`;
const CODE = `
float y = cogl_tex_coord_in[0].y * height;
cogl_color_out *= 1.0 - smoothstep(fade_start, fade_end, y);
`;

export interface VerticalFade extends Clutter.Effect {
    /** The actor's height and where the fade starts and ends, in physical pixels from its top. */
    setFade(height: number, start: number, end: number): void;
}

/** Shell.GLSLEffect, GNOME 50 and older. */
interface GLSLEffect extends Clutter.OffscreenEffect {
    vfunc_build_pipeline(): void;
    get_uniform_location(name: string): number;
    add_glsl_snippet(hook: Cogl.SnippetHook, declarations: string, code: string, isReplace: boolean): void;
    set_uniform_float(location: number, components: number, value: number[]): void;
}
type GLSLEffectClass = new () => GLSLEffect;

/** Cogl.Snippet.new() is a constructor the typings miss. */
const Snippet = Cogl.Snippet as unknown as {
    new: (hook: Cogl.SnippetHook, declarations: string, post: string | null) => Cogl.Snippet;
};

function defineGLSLEffect(Base: GLSLEffectClass): new () => VerticalFade {
    class VerticalFadeGLSL extends Base implements VerticalFade {
        static {
            GObject.registerClass(this);
        }

        private readonly _locations: readonly [height: number, start: number, end: number];

        constructor() {
            super();
            this._locations = [
                this.get_uniform_location('height'),
                this.get_uniform_location('fade_start'),
                this.get_uniform_location('fade_end'),
            ];
            this.setFade(1, 1, 1);
        }

        override vfunc_build_pipeline(): void {
            this.add_glsl_snippet(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, CODE, false);
        }

        setFade(height: number, start: number, end: number): void {
            const [heightAt, startAt, endAt] = this._locations;
            this.set_uniform_float(heightAt, 1, [height]);
            this.set_uniform_float(startAt, 1, [start]);
            this.set_uniform_float(endAt, 1, [end]);
            this.queue_repaint();
        }
    }
    return VerticalFadeGLSL;
}

function defineShaderEffect(): new () => VerticalFade {
    class VerticalFadeShader extends Clutter.ShaderEffect implements VerticalFade {
        static {
            GObject.registerClass(this);
        }

        constructor() {
            super();
            this.setFade(1, 1, 1);
        }

        override vfunc_get_static_snippet(): Cogl.Snippet {
            return Snippet.new(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, CODE);
        }

        setFade(height: number, start: number, end: number): void {
            this.set_uniform_float('height', 1, [height]);
            this.set_uniform_float('fade_start', 1, [start]);
            this.set_uniform_float('fade_end', 1, [end]);
            this.queue_repaint();
        }
    }
    return VerticalFadeShader;
}

let EffectClass: (new () => VerticalFade) | null = null;

export function createVerticalFade(): VerticalFade {
    if (!EffectClass) {
        const glsl = (Shell as unknown as {GLSLEffect?: GLSLEffectClass}).GLSLEffect;
        EffectClass = glsl ? defineGLSLEffect(glsl) : defineShaderEffect();
    }
    return new EffectClass();
}
