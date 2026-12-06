#include <gdk/gdk.h>
#include <gdk/gdkwayland.h>
#include <stdlib.h>
#include <string.h>
#include <wayland-client.h>

struct native_pane {
    struct wl_display *display;
    struct wl_registry *registry;
    struct wl_compositor *compositor;
    struct wl_subcompositor *subcompositor;
    struct wl_surface *surface;
    struct wl_subsurface *subsurface;
};

static void global(void *data, struct wl_registry *registry, uint32_t id,
                   const char *interface, uint32_t version) {
    struct native_pane *pane = data;
    if (strcmp(interface, "wl_compositor") == 0 && version >= 3)
        pane->compositor = wl_registry_bind(registry, id, &wl_compositor_interface, 3);
    if (strcmp(interface, "wl_subcompositor") == 0)
        pane->subcompositor = wl_registry_bind(registry, id, &wl_subcompositor_interface, 1);
}
static void removed(void *data, struct wl_registry *registry, uint32_t id) {}
static const struct wl_registry_listener listener = {global, removed};

void pane_destroy(struct native_pane *pane) {
    if (pane->subsurface) wl_subsurface_destroy(pane->subsurface);
    if (pane->surface) wl_surface_destroy(pane->surface);
    if (pane->subcompositor) wl_subcompositor_destroy(pane->subcompositor);
    if (pane->compositor) wl_compositor_destroy(pane->compositor);
    if (pane->registry) wl_registry_destroy(pane->registry);
    wl_display_flush(pane->display);
    free(pane);
}

struct native_pane *pane_new(GdkWindow *top) {
    GdkDisplay *gdk = gdk_window_get_display(top);
    if (!GDK_IS_WAYLAND_DISPLAY(gdk)) return NULL;
    struct wl_surface *parent = gdk_wayland_window_get_wl_surface(top);
    if (!parent) return NULL;

    struct native_pane *pane = calloc(1, sizeof(*pane));
    if (!pane) return NULL;
    pane->display = gdk_wayland_display_get_wl_display(gdk);
    pane->registry = wl_display_get_registry(pane->display);
    wl_registry_add_listener(pane->registry, &listener, pane);
    if (wl_display_roundtrip(pane->display) < 0 || !pane->compositor || !pane->subcompositor) {
        pane_destroy(pane);
        return NULL;
    }

    pane->surface = wl_compositor_create_surface(pane->compositor);
    pane->subsurface = wl_subcompositor_get_subsurface(pane->subcompositor, pane->surface, parent);
    wl_subsurface_set_desync(pane->subsurface);
    struct wl_region *empty = wl_compositor_create_region(pane->compositor);
    wl_surface_set_input_region(pane->surface, empty);
    wl_region_destroy(empty);
    return pane;
}

void pane_size(struct native_pane *pane, int x, int y, int scale) {
    wl_subsurface_set_position(pane->subsurface, x, y);
    wl_surface_set_buffer_scale(pane->surface, scale);
}

void *pane_display(struct native_pane *pane) { return pane->display; }
void *pane_surface(struct native_pane *pane) { return pane->surface; }
