/**
 * Cuts an actor to a rounded rectangle (clip_to_allocation can only clip
 * square). Antialiased; works on premultiplied colors.
 *
 * GNOME 51 folded Shell.GLSLEffect into Clutter.ShaderEffect (with a new,
 * snippet-based API), so there are two implementations of the same shader;
 * each is registered only on the versions that have its base class.
 */
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';

const DECLARATIONS = `
uniform vec2 bounds;
uniform float radius;
`;
const CODE = `
vec2 p = cogl_tex_coord_in[0].xy * bounds;
vec2 q = abs(p - bounds * 0.5) - (bounds * 0.5 - radius);
float dist = length(max(q, 0.0)) - radius;
cogl_color_out *= clamp(0.5 - dist, 0.0, 1.0);
`;

export interface RoundedCorners extends Clutter.Effect {
    /** Size of the actor and corner radius, in physical pixels. */
    setBounds(width: number, height: number, radius: number): void;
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

function defineGLSLEffect(Base: GLSLEffectClass): new () => RoundedCorners {
    class RoundedCornersGLSL extends Base implements RoundedCorners {
        static {
            GObject.registerClass(this);
        }

        private readonly _boundsLocation: number;
        private readonly _radiusLocation: number;

        constructor() {
            super();
            this._boundsLocation = this.get_uniform_location('bounds');
            this._radiusLocation = this.get_uniform_location('radius');
            this.setBounds(1, 1, 0);
        }

        override vfunc_build_pipeline(): void {
            this.add_glsl_snippet(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, CODE, false);
        }

        setBounds(width: number, height: number, radius: number): void {
            this.set_uniform_float(this._boundsLocation, 2, [width, height]);
            this.set_uniform_float(this._radiusLocation, 1, [radius]);
            this.queue_repaint();
        }
    }
    return RoundedCornersGLSL;
}

function defineShaderEffect(): new () => RoundedCorners {
    class RoundedCornersShader extends Clutter.ShaderEffect implements RoundedCorners {
        static {
            GObject.registerClass(this);
        }

        constructor() {
            super();
            this.setBounds(1, 1, 0);
        }

        override vfunc_get_static_snippet(): Cogl.Snippet {
            return Snippet.new(Cogl.SnippetHook.FRAGMENT, DECLARATIONS, CODE);
        }

        setBounds(width: number, height: number, radius: number): void {
            this.set_uniform_float('bounds', 2, [width, height]);
            this.set_uniform_float('radius', 1, [radius]);
            this.queue_repaint();
        }
    }
    return RoundedCornersShader;
}

let EffectClass: (new () => RoundedCorners) | null = null;

export function createRoundedCorners(): RoundedCorners {
    if (!EffectClass) {
        const glsl = (Shell as unknown as {GLSLEffect?: GLSLEffectClass}).GLSLEffect;
        EffectClass = glsl ? defineGLSLEffect(glsl) : defineShaderEffect();
    }
    return new EffectClass();
}
