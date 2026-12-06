#include <gtk/gtk.h>
#include <gtk/gtk-a11y.h>
#include <gdk/gdkwayland.h>
#include <stdint.h>
#include <stdbool.h>

typedef struct {
    GtkWidgetAccessible base;
    AtkSocket *socket;
} RuneAccessible;
typedef GtkWidgetAccessibleClass RuneAccessibleClass;
G_DEFINE_TYPE(RuneAccessible, rune_accessible, GTK_TYPE_WIDGET_ACCESSIBLE)

static gint children(AtkObject *object) {
    RuneAccessible *self = (RuneAccessible *)object;
    return atk_socket_is_occupied(self->socket) ? 1 : 0;
}

static AtkObject *child(AtkObject *object, gint index) {
    RuneAccessible *self = (RuneAccessible *)object;
    return index == 0 && children(object) ? ATK_OBJECT(g_object_ref(self->socket)) : NULL;
}

static void rune_accessible_finalize(GObject *object) {
    RuneAccessible *self = (RuneAccessible *)object;
    g_clear_object(&self->socket);
    G_OBJECT_CLASS(rune_accessible_parent_class)->finalize(object);
}

static void rune_accessible_init(RuneAccessible *self) {
    self->socket = ATK_SOCKET(atk_socket_new());
    atk_object_set_role(ATK_OBJECT(self), ATK_ROLE_PANEL);
    atk_object_set_name(ATK_OBJECT(self), "Rune pane");
    atk_object_set_parent(ATK_OBJECT(self->socket), ATK_OBJECT(self));
}

static void rune_accessible_class_init(RuneAccessibleClass *klass) {
    G_OBJECT_CLASS(klass)->finalize = rune_accessible_finalize;
    ATK_OBJECT_CLASS(klass)->get_n_children = children;
    ATK_OBJECT_CLASS(klass)->ref_child = child;
}

typedef GtkDrawingArea RuneCanvas;
typedef GtkDrawingAreaClass RuneCanvasClass;
G_DEFINE_TYPE(RuneCanvas, rune_canvas, GTK_TYPE_DRAWING_AREA)
static void rune_canvas_init(RuneCanvas *canvas) {}
static void rune_canvas_class_init(RuneCanvasClass *klass) {
    gtk_widget_class_set_accessible_type(GTK_WIDGET_CLASS(klass), rune_accessible_get_type());
}

GtkDrawingArea *rune_canvas_new(void) {
    return g_object_new(rune_canvas_get_type(), NULL);
}

void rune_canvas_link(GtkDrawingArea *canvas, const char *plug) {
    RuneAccessible *self = (RuneAccessible *)gtk_widget_get_accessible(GTK_WIDGET(canvas));
    if (atk_socket_is_occupied(self->socket)) {
        g_signal_emit_by_name(self, "children-changed::remove", 0, self->socket, NULL);
        atk_object_set_parent(ATK_OBJECT(self->socket), NULL);
        g_clear_object(&self->socket);
        self->socket = ATK_SOCKET(atk_socket_new());
        atk_object_set_parent(ATK_OBJECT(self->socket), ATK_OBJECT(self));
    }
    if (plug) {
        atk_socket_embed(self->socket, plug);
        g_signal_emit_by_name(self, "children-changed::add", 0, self->socket, NULL);
    }
}

typedef gboolean (*RuneScroll)(void *, gdouble, gdouble, gdouble, gdouble, gboolean, GdkModifierType);
typedef int (*RuneTouch)(void *, uintptr_t, int, gdouble, gdouble);
typedef int (*RuneGesture)(void *, uintptr_t, int, int, gdouble, gdouble, gdouble, gdouble);
struct rune_pointer_route {
    GtkWidget *owner;
    RuneScroll scroll;
    RuneTouch touch;
    RuneGesture gesture;
    void *data;
};

static void default_gdk_event(GdkEvent *event, gpointer data) {
    gtk_main_do_event(event);
}

static void route_gdk_event(GdkEvent *event, gpointer data) {
    struct rune_pointer_route *route = data;
    GdkWindow *top = gtk_widget_get_window(route->owner);
    GdkEventType type = gdk_event_get_event_type(event);
    bool touch = type == GDK_TOUCH_BEGIN || type == GDK_TOUCH_UPDATE || type == GDK_TOUCH_END || type == GDK_TOUCH_CANCEL;
    bool pinch = type == GDK_TOUCHPAD_PINCH;
    bool gesture = pinch || type == GDK_TOUCHPAD_SWIPE;
    if (top && (type == GDK_SCROLL || touch || gesture)) {
        GdkWindow *window = gdk_event_get_window(event);
        gdouble x, y;
        if (window && gdk_window_get_effective_toplevel(window) == top
            && gdk_event_get_coords(event, &x, &y)) {
            while (window && window != top) {
                gdk_window_coords_to_parent(window, x, y, &x, &y);
                window = gdk_window_get_effective_parent(window);
            }
            if (window == top && gesture) {
                int phase = pinch ? event->touchpad_pinch.phase : event->touchpad_swipe.phase;
                int action = route->gesture(route->data, (uintptr_t)gdk_event_get_device(event), pinch, phase,
                    x, y, pinch ? event->touchpad_pinch.scale : 1.0, pinch ? event->touchpad_pinch.angle_delta : 0.0);
                if (action == 2) {
                    GdkEvent *cancel = gdk_event_copy(event);
                    if (pinch) cancel->touchpad_pinch.phase = GDK_TOUCHPAD_GESTURE_PHASE_CANCEL;
                    else cancel->touchpad_swipe.phase = GDK_TOUCHPAD_GESTURE_PHASE_CANCEL;
                    gtk_main_do_event(cancel);
                    gdk_event_free(cancel);
                }
                if (action) return;
            } else if (window == top && touch) {
                int phase = type == GDK_TOUCH_BEGIN ? 0 : type == GDK_TOUCH_UPDATE ? 1 : type == GDK_TOUCH_END ? 2 : 3;
                int action = route->touch(route->data, (uintptr_t)gdk_event_get_event_sequence(event), phase, x, y);
                if (action == 2) {
                    GdkEvent *cancel = gdk_event_copy(event);
                    cancel->type = GDK_TOUCH_CANCEL;
                    gtk_main_do_event(cancel);
                    gdk_event_free(cancel);
                }
                if (action) return;
            } else if (window == top && type == GDK_SCROLL) {
                gdouble dx = 0, dy = 0;
                gboolean precise = gdk_event_get_scroll_deltas(event, &dx, &dy);
                GdkScrollDirection direction = GDK_SCROLL_SMOOTH;
                if (!precise && gdk_event_get_scroll_direction(event, &direction)) {
                    switch (direction) {
                        case GDK_SCROLL_UP: dy = -1; break;
                        case GDK_SCROLL_DOWN: dy = 1; break;
                        case GDK_SCROLL_LEFT: dx = -1; break;
                        case GDK_SCROLL_RIGHT: dx = 1; break;
                        case GDK_SCROLL_SMOOTH: break;
                    }
                }
                GdkModifierType modifiers = 0;
                gdk_event_get_state(event, &modifiers);
                if (route->scroll(route->data, x, y, dx, dy, precise, modifiers)) return;
            }
        }
    }
    gtk_main_do_event(event);
}

void rune_install_input_router(GtkWidget *owner, RuneScroll scroll, RuneTouch touch, RuneGesture gesture, void *data) {
    struct rune_pointer_route *route = g_new(struct rune_pointer_route, 1);
    *route = (struct rune_pointer_route) {owner, scroll, touch, gesture, data};
    gdk_event_handler_set(route_gdk_event, route, g_free);
}

void rune_restore_gdk_handler(void) {
    gdk_event_handler_set(default_gdk_event, NULL, NULL);
}


void rune_set_wayland_app_id(GdkWindow *window, const char *app_id) {
    if (window && GDK_IS_WAYLAND_WINDOW(window))
        gdk_wayland_window_set_application_id(window, app_id);
}
