/** The bit of GdkWayland the test window uses (no @girs package ships it). */
declare module 'gi://GdkWayland?version=4.0' {
    import type Gdk from 'gi://Gdk?version=4.0';

    namespace GdkWayland {
        abstract class WaylandToplevel extends Gdk.Surface {
            /** Sets the window's Wayland app id (xdg_toplevel.set_app_id). */
            set_application_id(applicationId: string): void;
        }
    }
    export default GdkWayland;
}
