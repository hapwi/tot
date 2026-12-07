#include <gdk/gdk.h>
#include <gdk/gdkwayland.h>
#include <stdlib.h>
#include <poll.h>
#include <stdbool.h>
#include <time.h>
#include <errno.h>
#include <string.h>
#include <wayland-client.h>
#include "presentation-time-client.h"

struct native_pane {
    struct wl_display *display;
    bool owns_display;
    struct wl_event_queue *events;
    struct wp_presentation *presentation;
    struct wl_list feedback;
    uint64_t last_presented;
    struct wl_registry *registry;
    struct wl_compositor *compositor;
    struct wl_subcompositor *subcompositor;
    struct wl_surface *surface;
    struct wl_subsurface *subsurface;
    struct wl_list seats;
    bool seat_probe_failed;
};

struct probed_seat {
    struct wl_seat *seat;
    struct wl_list link;
    uint32_t name;
    uint32_t capabilities;
    bool ready;
};

static void seat_capabilities(void *data, struct wl_seat *seat, uint32_t capabilities) {
    struct probed_seat *probe = data;
    probe->capabilities = capabilities;
    probe->ready = true;
}
static const struct wl_seat_listener seat_listener = {seat_capabilities, NULL};

static void remove_seat(struct probed_seat *probe) {
    wl_list_remove(&probe->link);
    wl_seat_destroy(probe->seat);
    free(probe);
}

static void global(void *data, struct wl_registry *registry, uint32_t id,
                   const char *interface, uint32_t version) {
    struct native_pane *pane = data;
    if (strcmp(interface, "wl_compositor") == 0 && version >= 3)
        pane->compositor = wl_registry_bind(registry, id, &wl_compositor_interface, 3);
    if (strcmp(interface, "wl_subcompositor") == 0)
        pane->subcompositor = wl_registry_bind(registry, id, &wl_subcompositor_interface, 1);
    if (strcmp(interface, "wp_presentation") == 0)
        pane->presentation = wl_registry_bind(registry, id, &wp_presentation_interface, 1);
    if (pane->owns_display && strcmp(interface, "wl_seat") == 0) {
        struct probed_seat *probe = calloc(1, sizeof(*probe));
        if (!probe) { pane->seat_probe_failed = true; return; }
        probe->seat = wl_registry_bind(registry, id, &wl_seat_interface, 1);
        if (!probe->seat) { free(probe); pane->seat_probe_failed = true; return; }
        probe->name = id;
        wl_list_insert(&pane->seats, &probe->link);
        wl_seat_add_listener(probe->seat, &seat_listener, probe);
    }
}
static void removed(void *data, struct wl_registry *registry, uint32_t id) {
    struct native_pane *pane = data;
    struct probed_seat *probe, *next;
    wl_list_for_each_safe(probe, next, &pane->seats, link) {
        if (probe->name == id) remove_seat(probe);
    }
}
static const struct wl_registry_listener listener = {global, removed};

struct submitted_frame {
    struct native_pane *pane;
    struct wp_presentation_feedback *feedback;
    struct wl_list link;
    uint64_t generation;
};

static void feedback_free(struct submitted_frame *frame) {
    wl_list_remove(&frame->link);
    wp_presentation_feedback_destroy(frame->feedback);
    free(frame);
}

static void presentation_clock(void *data, struct wp_presentation *presentation, uint32_t clock) {}
static const struct wp_presentation_listener presentation_listener = {presentation_clock};
static void sync_output(void *data, struct wp_presentation_feedback *feedback, struct wl_output *output) {}
static void presented(void *data, struct wp_presentation_feedback *feedback, uint32_t sec_hi,
                      uint32_t sec_lo, uint32_t nsec, uint32_t refresh, uint32_t seq_hi,
                      uint32_t seq_lo, uint32_t flags) {
    struct submitted_frame *frame = data;
    if (frame->generation > frame->pane->last_presented)
        frame->pane->last_presented = frame->generation;
    feedback_free(frame);
}

static void discarded(void *data, struct wp_presentation_feedback *feedback) {
    feedback_free(data);
}

static const struct wp_presentation_feedback_listener feedback_listener = {sync_output, presented, discarded};

void pane_track_frame(struct native_pane *pane, uint64_t generation) {
    if (wl_list_length(&pane->feedback) >= 16) return;
    struct submitted_frame *frame = calloc(1, sizeof(*frame));
    if (!frame) return;
    frame->pane = pane;
    frame->generation = generation;
    frame->feedback = wp_presentation_feedback(pane->presentation, pane->surface);
    if (!frame->feedback) { free(frame); return; }
    wl_proxy_set_queue((struct wl_proxy *)frame->feedback, pane->events);
    wp_presentation_feedback_add_listener(frame->feedback, &feedback_listener, frame);
    wl_list_insert(&pane->feedback, &frame->link);
}

uint64_t pane_last_presented(struct native_pane *pane) {
    if (wl_display_dispatch_queue_pending(pane->display, pane->events) < 0) return 0;
    return pane->last_presented;
}

void pane_destroy(struct native_pane *pane) {
    struct submitted_frame *frame, *next;
    wl_list_for_each_safe(frame, next, &pane->feedback, link) feedback_free(frame);
    struct probed_seat *seat, *next_seat;
    wl_list_for_each_safe(seat, next_seat, &pane->seats, link) remove_seat(seat);
    if (pane->presentation) wp_presentation_destroy(pane->presentation);
    if (pane->subsurface) wl_subsurface_destroy(pane->subsurface);
    if (pane->surface) wl_surface_destroy(pane->surface);
    if (pane->subcompositor) wl_subcompositor_destroy(pane->subcompositor);
    if (pane->compositor) wl_compositor_destroy(pane->compositor);
    if (pane->registry) wl_registry_destroy(pane->registry);
    wl_display_flush(pane->display);
    if (pane->events) wl_event_queue_destroy(pane->events);
    if (pane->owns_display) wl_display_disconnect(pane->display);
    free(pane);
}

static void registry_ready(void *state, struct wl_callback *callback, uint32_t serial) {
    *(bool *)state = true;
}
static const struct wl_callback_listener registry_listener = {registry_ready};

static bool wait_for_registry(struct native_pane *pane) {
    struct wl_callback *callback = wl_display_sync(pane->display);
    if (!callback) return false;
    bool done = false, pending_read = false;
    wl_proxy_set_queue((struct wl_proxy *)callback, pane->events);
    wl_callback_add_listener(callback, &registry_listener, &done);
    struct timespec start, now;
    clock_gettime(CLOCK_MONOTONIC, &start);
    while (!done) {
        if (wl_display_dispatch_queue_pending(pane->display, pane->events) < 0) break;
        if (done) break;
        if (wl_display_prepare_read_queue(pane->display, pane->events) != 0) continue;
        pending_read = true;
        int flush_ok = wl_display_flush(pane->display);
        struct pollfd fd = { .fd = wl_display_get_fd(pane->display), .events = POLLIN };
        if (flush_ok < 0 && errno == EAGAIN) fd.events |= POLLOUT;
        else if (flush_ok < 0) break;
        clock_gettime(CLOCK_MONOTONIC, &now);
        long elapsed = (now.tv_sec - start.tv_sec) * 1000 + (now.tv_nsec - start.tv_nsec) / 1000000;
        if (elapsed >= 1500 || poll(&fd, 1, 1500 - (int)elapsed) <= 0) break;
        if (fd.revents & (POLLERR | POLLHUP | POLLNVAL)) break;
        if (fd.revents & POLLIN) {
            pending_read = false;
            if (wl_display_read_events(pane->display) < 0) break;
        } else {
            wl_display_cancel_read(pane->display);
            pending_read = false;
        }
    }
    if (pending_read) wl_display_cancel_read(pane->display);
    wl_callback_destroy(callback);
    return done;
}

static struct native_pane *pane_allocate(struct wl_display *display, bool owns_display) {
    struct native_pane *pane = calloc(1, sizeof(*pane));
    if (!pane) {
        if (owns_display) wl_display_disconnect(display);
        return NULL;
    }
    pane->display = display;
    pane->owns_display = owns_display;
    wl_list_init(&pane->feedback);
    wl_list_init(&pane->seats);
    pane->events = wl_display_create_queue(pane->display);
    if (!pane->events) { pane_destroy(pane); return NULL; }
    pane->registry = wl_display_get_registry(pane->display);
    if (!pane->registry) { pane_destroy(pane); return NULL; }
    wl_proxy_set_queue((struct wl_proxy *)pane->registry, pane->events);
    wl_registry_add_listener(pane->registry, &listener, pane);
    if (!wait_for_registry(pane) || !pane->compositor || !pane->subcompositor || !pane->presentation) {
        pane_destroy(pane);
        return NULL;
    }
    wp_presentation_add_listener(pane->presentation, &presentation_listener, pane);
    pane->surface = wl_compositor_create_surface(pane->compositor);
    if (!pane->surface) { pane_destroy(pane); return NULL; }
    return pane;
}

struct native_pane *pane_probe(bool allow_touch_fixture, int *reason) {
    *reason = 0;
    if (getenv("WAYLAND_SOCKET")) return NULL;
    struct wl_display *display = wl_display_connect(NULL);
    struct native_pane *pane = display ? pane_allocate(display, true) : NULL;
    if (!pane || allow_touch_fixture) return pane;
    // The registry roundtrip advertised seat globals; seat bindings need a second
    // roundtrip to learn their capabilities before we commit to the GTK host.
    if (pane->seat_probe_failed || !wait_for_registry(pane)) *reason = 2;
    struct probed_seat *seat;
    wl_list_for_each(seat, &pane->seats, link) {
        if (!seat->ready) *reason = 2;
        else if (seat->capabilities & WL_SEAT_CAPABILITY_TOUCH) *reason = 1;
    }
    if (!*reason) return pane;
    pane_destroy(pane);
    return NULL;
}

struct native_pane *pane_new(GdkWindow *top) {
    GdkDisplay *gdk = gdk_window_get_display(top);
    if (!GDK_IS_WAYLAND_DISPLAY(gdk)) return NULL;
    struct wl_surface *parent = gdk_wayland_window_get_wl_surface(top);
    if (!parent) return NULL;
    struct native_pane *pane = pane_allocate(gdk_wayland_display_get_wl_display(gdk), false);
    if (!pane) return NULL;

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
