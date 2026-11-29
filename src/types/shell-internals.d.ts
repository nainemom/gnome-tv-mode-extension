// Private GNOME Shell fields TV mode uses that the typings leave out. They
// exist in every supported version (the integration tests use them all).
import type Clutter from 'gi://Clutter';
import type St from 'gi://St';
import type {PopupMenuItem} from '@girs/gnome-shell/ui/popupMenu';

declare module '@girs/gnome-shell/ui/appMenu' {
    interface AppMenu {
        _toggleFavoriteItem: PopupMenuItem;
    }
}

declare module '@girs/gnome-shell/ui/panel' {
    interface Panel {
        /** The top bar's right side: status icons, quick settings. */
        _rightBox: St.BoxLayout;
    }
}

declare module '@girs/gnome-shell/ui/layout' {
    // The class declares its signals but not a connect() that knows them.
    interface LayoutManager {
        connect<K extends keyof LayoutManager.SignalSignatures>(
            signal: K,
            callback: (obj: this, ...args: Parameters<LayoutManager.SignalSignatures[K]>) => void,
        ): number;
    }
}

declare module '@girs/gnome-shell/ui/windowManager' {
    interface WindowManager {
        /** Asked before animating a window (map, destroy, minimize...). */
        _shouldAnimateActor(actor: Clutter.Actor, types: readonly number[]): boolean;
    }
}

declare module '@girs/gnome-shell/ui/sessionMode' {
    // Fields every session mode has (merged from the current mode).
    interface SessionMode<Mode, S> {
        isLocked: boolean;
        hasOverview: boolean;
        allowSettings: boolean;
    }
}
