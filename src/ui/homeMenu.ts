/**
 * The menu the remote's Home button opens, big and in the middle of the
 * primary monitor, over home or the app in front. It is a regular GNOME
 * popup menu: arrows move between items, Enter picks one, and Cancel (the
 * last item) or Back closes it.
 */
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';
import {gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

export interface MenuAction {
    readonly label: string;
    /** A symbolic icon name. */
    readonly icon: string;
    readonly activate: () => void;
}

/** An item, or null for a separator. */
export type MenuEntry = MenuAction | null;

export class HomeMenu {
    /** What the menu hangs from: an invisible point on screen. */
    private readonly _anchor = new St.Widget({width: 1, height: 1, opacity: 0});
    private readonly _menu: PopupMenu.PopupMenu;
    private readonly _manager: PopupMenu.PopupMenuManager;

    constructor() {
        Main.uiGroup.add_child(this._anchor);
        this._menu = new PopupMenu.PopupMenu(this._anchor, 0.5, St.Side.TOP);
        this._menu.actor.add_style_class_name('tvmode-home-menu');
        this._manager = new PopupMenu.PopupMenuManager(this._anchor);
        this._manager.addMenu(this._menu);
        Main.uiGroup.add_child(this._menu.actor);
        this._menu.actor.hide();
        // Back is Escape or BackSpace; GNOME's menus close on Escape only.
        this._menu.actor.connect('key-press-event', (_a, event) => {
            if (event.get_key_symbol() !== Clutter.KEY_BackSpace) return Clutter.EVENT_PROPAGATE;
            this.close();
            return Clutter.EVENT_STOP;
        });
        // Its size is only final once it's on screen (styled): keep it centered.
        this._menu.actor.connect('notify::height', () => {
            if (this._menu.isOpen) this._center();
        });
    }

    get isOpen(): boolean {
        return this._menu.isOpen;
    }

    open(entries: readonly MenuEntry[]): void {
        this._menu.removeAll();
        for (const entry of entries) {
            if (entry)
                this._menu.addAction(entry.label, () => entry.activate(), Gio.ThemedIcon.new(entry.icon));
            else this._menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        }
        this._menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        // Just a label, set apart by the separator. Picking any item closes the menu.
        this._menu.addAction(_('Cancel'), () => undefined);

        this._center();
        this._menu.open(BoxPointer.PopupAnimation.FULL);
        this._center();
        this._menu.actor.navigate_focus(null, St.DirectionType.TAB_FORWARD, false);
    }

    /**
     * The menu hangs below its anchor: put the anchor half the menu's
     * height above the middle of the monitor.
     */
    private _center(): void {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor) return;
        const [, height] = this._menu.actor.get_preferred_height(-1);
        this._anchor.set_position(
            monitor.x + Math.round(monitor.width / 2),
            monitor.y + Math.max(0, Math.round((monitor.height - height) / 2)),
        );
        // The menu places itself next to the anchor when it's laid out.
        this._menu.actor.queue_relayout();
    }

    close(): void {
        this._menu.close(BoxPointer.PopupAnimation.FULL);
    }

    destroy(): void {
        this._menu.destroy();
        this._anchor.destroy();
    }
}
