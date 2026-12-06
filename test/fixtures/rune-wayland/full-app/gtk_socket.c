#include <gtk/gtk.h>
#include <gtk/gtk-a11y.h>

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
    atk_socket_embed(self->socket, plug);
    g_signal_emit_by_name(self, "children-changed::add", 0, self->socket, NULL);
}
