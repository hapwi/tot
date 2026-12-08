#if defined(__APPLE__)
#import <Cocoa/Cocoa.h>
#include "include/cef_application_mac.h"
#include "include/wrapper/cef_library_loader.h"
#else
#include "include/base/cef_bind.h"
#include "include/base/cef_callback.h"
#include "include/wrapper/cef_closure_task.h"
#endif

#include "include/cef_app.h"
#include "include/cef_client.h"
#include "include/cef_devtools_message_observer.h"
#include "include/cef_parser.h"

#include <cerrno>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <map>
#include <string_view>
#include <fcntl.h>
#include <unistd.h>

#if defined(__APPLE__)
@interface TotChromiumApplication : NSApplication <CefAppProtocol> {
  BOOL handlingSendEvent_;
}
@end

@implementation TotChromiumApplication
- (BOOL)isHandlingSendEvent { return handlingSendEvent_; }
- (void)setHandlingSendEvent:(BOOL)handling { handlingSendEvent_ = handling; }
- (void)sendEvent:(NSEvent*)event {
  CefScopedSendingEvent sendingEvent;
  [super sendEvent:event];
}
@end
#endif

namespace {
constexpr int kMaxTabs = 24;
constexpr int kMaxDimension = 4096;
constexpr size_t kMaxLine = 1024 * 1024;

bool Allowed(const CefString& url) {
  return url == "about:blank" || url.ToString().starts_with("https://") ||
         url.ToString().starts_with("http://");
}

void Emit(int tab, const char* kind, const CefString& text = {}) {
  const auto message = CefDictionaryValue::Create();
  message->SetInt("tab", tab);
  message->SetString("kind", kind);
  if (!text.empty()) message->SetString("text", text);
  const auto value = CefValue::Create();
  value->SetDictionary(message);
  auto wire = CefWriteJSON(value, JSON_WRITER_DEFAULT).ToString();
  std::puts(wire.c_str());
  std::fflush(stdout);
}

class Tab final : public CefClient, public CefDisplayHandler,
                  public CefRenderHandler, public CefLifeSpanHandler,
                  public CefLoadHandler, public CefRequestHandler,
                  public CefDevToolsMessageObserver {
 public:
  Tab(int id, std::filesystem::path frames)
      : id_(id), frame_(frames / (std::to_string(id) + ".bgra")),
        staging_(frames / (std::to_string(id) + ".tmp")) {}
  CefRefPtr<CefBrowser> browser;
  bool closed = false;

  CefRefPtr<CefDisplayHandler> GetDisplayHandler() override { return this; }
  CefRefPtr<CefRenderHandler> GetRenderHandler() override { return this; }
  CefRefPtr<CefLifeSpanHandler> GetLifeSpanHandler() override { return this; }
  CefRefPtr<CefLoadHandler> GetLoadHandler() override { return this; }
  CefRefPtr<CefRequestHandler> GetRequestHandler() override { return this; }

  bool OnBeforeBrowse(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame> frame,
                      CefRefPtr<CefRequest> request, bool, bool) override {
    return frame->IsMain() && !Allowed(request->GetURL());
  }

  bool OnBeforePopup(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame>, int,
                     const CefString&, const CefString&, CefLifeSpanHandler::WindowOpenDisposition,
                     bool, const CefPopupFeatures&, CefWindowInfo&,
                     CefRefPtr<CefClient>&, CefBrowserSettings&,
                     CefRefPtr<CefDictionaryValue>&, bool*) override {
    // An experimental managed surface never creates its own native browser window.
    return true;
  }

  void OnAfterCreated(CefRefPtr<CefBrowser> created) override {
    browser = created;
    devtools_ = browser->GetHost()->AddDevToolsMessageObserver(this);
  }

  void OnBeforeClose(CefRefPtr<CefBrowser>) override {
    devtools_ = nullptr;
    browser = nullptr;
    std::error_code error;
    std::filesystem::remove(frame_, error);
    std::filesystem::remove(staging_, error);
    closed = true;
    Emit(id_, "closed");
  }

  void OnAddressChange(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame> frame,
                       const CefString& url) override {
    if (frame->IsMain()) Emit(id_, "url", url);
  }

  void OnTitleChange(CefRefPtr<CefBrowser>, const CefString& title) override {
    Emit(id_, "title", title);
  }

  void OnLoadingStateChange(CefRefPtr<CefBrowser>, bool active, bool back, bool forward) override {
    Emit(id_, active ? "loading" : "loaded", back ? (forward ? "both" : "back") : (forward ? "forward" : "none"));
  }

  void OnLoadError(CefRefPtr<CefBrowser>, CefRefPtr<CefFrame> frame,
                   ErrorCode error, const CefString&, const CefString&) override {
    if (frame->IsMain() && error != ERR_ABORTED)
      Emit(id_, "failed", std::to_string(error));
  }

  void GetViewRect(CefRefPtr<CefBrowser>, CefRect& rect) override {
    rect = {0, 0, width_, height_};
  }

  bool GetScreenInfo(CefRefPtr<CefBrowser>, CefScreenInfo& screen) override {
    screen.device_scale_factor = scale_;
    screen.rect = screen.available_rect = {0, 0, width_, height_};
    return true;
  }

  void OnPaint(CefRefPtr<CefBrowser>, PaintElementType type, const RectList&,
               const void* buffer, int width, int height) override {
    if (type != PET_VIEW || width < 1 || height < 1 ||
        width > kMaxDimension || height > kMaxDimension) return;
    // Keep intermediate frames at their native pixel size during a live drag.
    // Only wait for matching dimensions when switching pixel density.
    if (scale_transition_) {
      if (std::abs(width - width_ * scale_) > 1 || std::abs(height - height_ * scale_) > 1) return;
      scale_transition_ = false;
    }
    {
      std::ofstream output(staging_, std::ios::binary | std::ios::trunc);
      const uint32_t dimensions[] = {static_cast<uint32_t>(width), static_cast<uint32_t>(height),
                                     static_cast<uint32_t>(scale_ * 1000)};
      output.write(reinterpret_cast<const char*>(dimensions), sizeof(dimensions));
      output.write(static_cast<const char*>(buffer), size_t{4} * width * height);
      if (!output) return;
    }
    std::error_code error;
    std::filesystem::rename(staging_, frame_, error);
    if (!error) Emit(id_, "frame");
  }

  bool OnDevToolsMessage(CefRefPtr<CefBrowser>, const void* bytes, size_t length) override {
    if (length <= kMaxLine) {
      std::fprintf(stdout, "{\"tab\":%d,\"kind\":\"cdp\",\"message\":", id_);
      std::fwrite(bytes, 1, length, stdout);
      std::fputs("}\n", stdout);
      std::fflush(stdout);
    }
    return true;
  }

  void Resize(int width, int height, double scale) {
    if (width < 1 || height < 1 || scale < 1 || scale > 3 ||
        width * scale > kMaxDimension || height * scale > kMaxDimension) return;
    if (width == width_ && height == height_ && scale == scale_) return;
    width_ = width;
    height_ = height;
    if (scale != scale_) {
      scale_ = scale;
      scale_transition_ = true;
      browser->GetHost()->NotifyScreenInfoChanged();
    }
    browser->GetHost()->WasResized();
  }

  void UserText(const CefString& text) {
    if (text.empty()) return;
    auto params = CefDictionaryValue::Create();
    params->SetString("text", text);
    UserInput("Input.insertText", params);
  }

  void UserKey(CefRefPtr<CefDictionaryValue> message) {
    auto params = CefDictionaryValue::Create();
    params->SetString("key", message->GetString("key"));
    params->SetInt("windowsVirtualKeyCode", message->GetInt("virtualKey"));
    params->SetInt("modifiers", message->GetInt("modifiers"));
    params->SetString("type", "rawKeyDown");
    if (message->GetString("key") == "Enter") {
      params->SetString("type", "keyDown");
      params->SetString("text", "\r");
    }
    if (const auto command = message->GetString("command"); !command.empty()) {
      auto commands = CefListValue::Create();
      commands->SetString(0, command);
      params->SetList("commands", commands);
    }
    UserInput("Input.dispatchKeyEvent", params->Copy(false));
    params->Remove("commands");
    params->Remove("text");
    params->SetString("type", "keyUp");
    UserInput("Input.dispatchKeyEvent", params);
  }

 private:
  void UserInput(const CefString& method, CefRefPtr<CefDictionaryValue> params) {
    // Keep these local input receipts outside the low IDs used by Tot Browse.
    if (++human_message_id_ == 0x7fffffff) human_message_id_ = 0x60000000;
    browser->GetHost()->ExecuteDevToolsMethod(human_message_id_, method, params);
  }
  int human_message_id_ = 0x60000000;
  int id_;
  std::filesystem::path frame_, staging_;
  int width_ = 800, height_ = 600;
  double scale_ = 1;
  bool scale_transition_ = false;
  CefRefPtr<CefRegistration> devtools_;
  IMPLEMENT_REFCOUNTING(Tab);
};

class Broker {
 public:
  explicit Broker(std::filesystem::path frames) : frames_(std::move(frames)) {}

  bool Poll() {
    if (!closing_) {
      for (int reads = 0; reads < 12; ++reads) {
        char chunk[16384];
        const auto bytes = read(STDIN_FILENO, chunk, sizeof(chunk));
        if (bytes == 0 || (bytes < 0 && errno != EAGAIN && errno != EINTR)) {
          Stop();
          break;
        }
        if (bytes < 0) break;
        input_.append(chunk, bytes);
        for (size_t end; (end = input_.find('\n')) != std::string::npos;) {
          const auto message = CefParseJSON(input_.substr(0, end), JSON_PARSER_RFC);
          input_.erase(0, end + 1);
          if (message && message->GetType() == VTYPE_DICTIONARY) Command(message->GetDictionary());
        }
        if (input_.size() > kMaxLine) {
          Stop();
          break;
        }
      }
    }
    std::erase_if(tabs_, [](const auto& entry) { return entry.second->closed; });
    return closing_ && tabs_.empty();
  }

 private:
  void Stop() {
    closing_ = true;
    for (const auto& [_, tab] : tabs_)
      if (tab->browser) tab->browser->GetHost()->CloseBrowser(true);
  }

  void Command(CefRefPtr<CefDictionaryValue> message) {
    const auto kind = message->GetString("kind");
    if (kind == "shutdown") { Stop(); return; }
    const int id = message->GetInt("tab");
    if (id <= 0) return;
    const auto found = tabs_.find(id);
    if (kind == "open") {
      if (found != tabs_.end() || tabs_.size() >= kMaxTabs) return;
      auto url = message->GetString("url");
      if (!Allowed(url)) return;
      CefWindowInfo window;
      window.SetAsWindowless(kNullWindowHandle);
      CefBrowserSettings settings;
      settings.windowless_frame_rate = 5;
      settings.background_color = CefColorSetARGB(255, 255, 255, 255);
      CefRefPtr<Tab> tab = new Tab(id, frames_);
      if (CefBrowserHost::CreateBrowserSync(window, tab, url, settings, nullptr, nullptr))
        tabs_.emplace(id, tab);
      else
        Emit(id, "failed", "browser creation failed");
      return;
    }
    if (found == tabs_.end()) return;
    const auto& tab = found->second;
    if (!tab->browser) return;
    auto browser = tab->browser;
    auto host = browser->GetHost();
    if (kind == "close") host->CloseBrowser(true);
    else if (kind == "resize") tab->Resize(message->GetInt("width"), message->GetInt("height"), message->GetDouble("scale"));
    else if (kind == "load") {
      const auto url = message->GetString("url");
      if (Allowed(url)) browser->GetMainFrame()->LoadURL(url);
    } else if (kind == "reload") browser->Reload();
    else if (kind == "stop") browser->StopLoad();
    else if (kind == "back") browser->GoBack();
    else if (kind == "forward") browser->GoForward();
    else if (kind == "present") {
      const bool visible = message->GetBool("active");
      host->SetWindowlessFrameRate(visible ? 60 : 5);
      if (visible) host->Invalidate(PET_VIEW);
    }
    else if (kind == "focus") host->SetFocus(message->GetBool("active"));
    else if (kind == "zoom") host->SetZoomLevel(message->GetDouble("level"));
    else if (kind == "key") tab->UserKey(message);
    else if (kind == "text") tab->UserText(message->GetString("text"));
    else if (kind == "annotate") {
      // Only Rune's local annotation toolbar sends the bundled overlay script.
      auto frame = browser->GetMainFrame();
      if (Allowed(frame->GetURL())) frame->ExecuteJavaScript(message->GetString("script"), "", 0);
    } else if (kind == "cdp") {
      if (auto request = message->GetValue("message")) {
        const auto wire = CefWriteJSON(request, JSON_WRITER_DEFAULT).ToString();
        host->SendDevToolsMessage(wire.data(), wire.size());
      }
    } else if (kind == "mouse" || kind == "wheel") {
      CefMouseEvent mouse;
      mouse.x = message->GetInt("x");
      mouse.y = message->GetInt("y");
      const auto phase = message->GetString("phase");
      mouse.modifiers = (phase == "down" || message->GetBool("drag")) ? EVENTFLAG_LEFT_MOUSE_BUTTON : 0;
      if (kind == "wheel") host->SendMouseWheelEvent(mouse, message->GetInt("dx"), message->GetInt("dy"));
      else if (phase == "move" || phase == "leave") host->SendMouseMoveEvent(mouse, phase == "leave");
      else if (phase == "down" || phase == "up") host->SendMouseClickEvent(mouse, MBT_LEFT, phase == "up", 1);
    }
  }

  std::filesystem::path frames_;
  std::map<int, CefRefPtr<Tab>> tabs_;
  std::string input_;
  bool closing_ = false;
};
#if defined(__linux__)
class LinuxApp final : public CefApp {
 public:
  void OnBeforeCommandLineProcessing(const CefString& process_type,
                                     CefRefPtr<CefCommandLine> command_line) override {
    if (!process_type.empty()) return;
    // Rune receives software paint buffers. Don’t initialize a second GPU surface.
    command_line->AppendSwitch("disable-gpu");
    const char* backend = std::getenv("TOT_RUNE_WINDOW_BACKEND");
    const std::string_view platform = backend ? backend : "";
    if (platform == "wayland" || platform == "x11")
      command_line->AppendSwitchWithValue("ozone-platform", backend);
  }

 private:
  IMPLEMENT_REFCOUNTING(LinuxApp);
};

void PollOnUiThread(Broker* broker) {
  if (broker->Poll())
    CefQuitMessageLoop();
  else
    CefPostDelayedTask(TID_UI, base::BindOnce(&PollOnUiThread, broker), 4);
}
#endif

int Run(const CefMainArgs& args, const std::filesystem::path& root) {
  std::error_code error;
  std::filesystem::create_directories(root / "frames", error);
  if (error) return 4;
  if (fcntl(STDIN_FILENO, F_SETFL, O_NONBLOCK) < 0) return 5;
  CefSettings settings;
  settings.windowless_rendering_enabled = true;
  settings.command_line_args_disabled = true;
  settings.log_severity = LOGSEVERITY_WARNING;
  CefString(&settings.root_cache_path) = (root / "profile").string();
  CefString(&settings.cache_path) = (root / "profile" / "Tot").string();
  CefRefPtr<CefApp> app;
#if defined(__linux__)
  app = new LinuxApp();
#endif
  if (!CefInitialize(args, settings, app, nullptr)) return CefGetExitCode();
  Broker broker(root / "frames");
#if defined(__APPLE__)
  Broker* owner = &broker;
  NSTimer* timer = [NSTimer timerWithTimeInterval:0.004 repeats:YES block:^(NSTimer*) {
    if (owner->Poll()) CefQuitMessageLoop();
  }];
  [[NSRunLoop mainRunLoop] addTimer:timer forMode:NSRunLoopCommonModes];
#else
  CefPostTask(TID_UI, base::BindOnce(&PollOnUiThread, &broker));
#endif
  Emit(0, "ready");
  CefRunMessageLoop();
#if defined(__APPLE__)
  [timer invalidate];
#endif
  CefShutdown();
  return 0;
}
}  // namespace

int main(int argc, char** argv) {
  const CefMainArgs args(argc, argv);
#if defined(__linux__)
  if (const int child = CefExecuteProcess(args, nullptr, nullptr); child >= 0) return child;
#endif
  if (argc != 2 || !std::filesystem::path(argv[1]).is_absolute()) return 2;
#if defined(__APPLE__)
  CefScopedLibraryLoader library;
  if (!library.LoadInMain()) return 3;
  @autoreleasepool {
    [TotChromiumApplication sharedApplication];
    [NSApp setActivationPolicy:NSApplicationActivationPolicyProhibited];
    return Run(args, argv[1]);
  }
#else
  return Run(args, argv[1]);
#endif
}
