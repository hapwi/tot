#include <gst/gst.h>
#include <stdio.h>
#include <string.h>

static const struct {
    const char *directory;
    const char *features[3];
} groups[] = {
    { "mp4", { "qtdemux", "aacparse" } },
    { "decoders", { "avdec_h264", "avdec_aac" } },
    { "output", { "autoaudiosink", "pulsesink" } },
};

int main(int argc, char **argv)
{
    gboolean fallback = argc == 3 && strcmp(argv[1], "--fallback") == 0;
    if (!fallback && argc != 1)
        return 2;

    GError *error = NULL;
    if (!gst_init_check(NULL, NULL, &error)) {
        fprintf(stderr, "Cannot initialize GStreamer: %s\n", error->message);
        g_error_free(error);
        return 2;
    }

    gboolean missing = FALSE;
    for (size_t i = 0; i < G_N_ELEMENTS(groups); i++) {
        gboolean group_missing = FALSE;
        for (size_t j = 0; groups[i].features[j]; j++) {
            const char *name = groups[i].features[j];
            GstElementFactory *factory = gst_element_factory_find(name);
            if (factory) {
                gst_object_unref(factory);
            } else {
                group_missing = TRUE;
                if (!fallback)
                    printf("Missing GStreamer element: %s\n", name);
            }
        }
        if (group_missing) {
            if (fallback)
                printf("%s%s/%s", missing ? ":" : "", argv[2], groups[i].directory);
            missing = TRUE;
        }
    }
    if (fallback)
        return 0;
    if (!missing)
        puts("Found the reference GStreamer elements for H.264/AAC MP4. This is not a playback test.");
    return missing ? 1 : 0;
}
