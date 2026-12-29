/* ============================================================================
 * band hero — native desktop launcher (Windows)
 *
 * One .exe that carries the whole game and runs it in its own window, the way
 * a game does: no browser chrome, no address bar, no terminal window.
 *
 * How it works
 *   1. The game files are appended to this executable at build time
 *      (see tools/build-exe.py).
 *   2. At start the program reads its own image and opens a tiny HTTP server on
 *      127.0.0.1 at a free port — Web Audio refuses to load the built-in
 *      recordings from file://, so the game needs an http origin.
 *   3. The window is a native Win32 window with a WebView2 control (the Edge
 *      engine that ships with Windows) pointed at that address. Same engine as
 *      a browser, but it looks and behaves like a normal program.
 *   4. If WebView2 is not installed, the game is opened in the default browser
 *      instead, so the executable never leaves the player stuck.
 *
 * The payload can also be served by a plain POSIX build (--host-test in
 * tools/build-exe.py); that is how the server half is tested on Linux.
 *
 * Payload layout:
 *     [executable][record][record]...[trailer]
 *   record  = u32 dataSize, u16 pathLen, path bytes, data bytes
 *   trailer = "BANDHR01" (8), u32 indexOffset, u32 recordCount,
 *             u32 payloadBytes, u32 reserved            (24 bytes total)
 * ==========================================================================*/

#define _CRT_SECURE_NO_WARNINGS

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

#ifdef _WIN32
#  define WIN32_LEAN_AND_MEAN
#  include <winsock2.h>
#  include <ws2tcpip.h>
#  include <windows.h>
#  include <shellapi.h>
#  include <objbase.h>
#  include <process.h>
typedef SOCKET sock_t;
#  define SOCK_CLOSE closesocket
#  define SOCK_BAD INVALID_SOCKET
#else
#  include <sys/types.h>
#  include <sys/socket.h>
#  include <netinet/in.h>
#  include <arpa/inet.h>
#  include <unistd.h>
typedef int sock_t;
#  define SOCK_CLOSE close
#  define SOCK_BAD (-1)
#endif

#define TRAILER_SIZE 24
#define MAX_ENTRIES 4096

static const char TRAILER_MAGIC[8] = {'B', 'A', 'N', 'D', 'H', 'R', '0', '1'};

typedef struct {
  char *path;
  const unsigned char *data;
  unsigned long size;
} entry_t;

static unsigned char *g_image = NULL;
static unsigned long g_image_size = 0;
static entry_t *g_entries = NULL;
static int g_entry_count = 0;

static sock_t g_server = SOCK_BAD;
static int g_port = 0;

/* ------------------------------------------------------------------ helpers */

static unsigned int rd32(const unsigned char *p) {
  return (unsigned int)p[0] | ((unsigned int)p[1] << 8) |
         ((unsigned int)p[2] << 16) | ((unsigned int)p[3] << 24);
}

static unsigned int rd16(const unsigned char *p) {
  return (unsigned int)p[0] | ((unsigned int)p[1] << 8);
}

static int ci_eq(const char *a, const char *b) {
  while (*a && *b) {
    char ca = *a, cb = *b;
    if (ca >= 'A' && ca <= 'Z') ca = (char)(ca - 'A' + 'a');
    if (cb >= 'A' && cb <= 'Z') cb = (char)(cb - 'A' + 'a');
    if (ca != cb) return 0;
    a++; b++;
  }
  return *a == *b;
}

static int ci_prefix(const char *s, const char *prefix) {
  while (*prefix) {
    char a = *s, b = *prefix;
    if (a >= 'A' && a <= 'Z') a = (char)(a - 'A' + 'a');
    if (b >= 'A' && b <= 'Z') b = (char)(b - 'A' + 'a');
    if (a != b) return 0;
    s++; prefix++;
  }
  return 1;
}

static int ends_with_ci(const char *s, const char *suffix) {
  size_t ls = strlen(s), lf = strlen(suffix);
  return ls >= lf && ci_eq(s + ls - lf, suffix);
}

/* ------------------------------------------------------ payload from own exe */

static int load_game(const char *exe_path) {
  FILE *f = NULL;
  long size = 0;
  const unsigned char *trailer;
  unsigned int index_offset, count, payload_bytes, i;
  unsigned long pos;

#ifdef _WIN32
  (void)exe_path;
  {
    wchar_t wpath[1024];
    DWORD n = GetModuleFileNameW(NULL, wpath, 1024);
    if (n == 0 || n >= 1024) return -1;
    f = _wfopen(wpath, L"rb");
  }
#else
  f = fopen(exe_path, "rb");
#endif
  if (!f) return -1;

  if (fseek(f, 0, SEEK_END) != 0) { fclose(f); return -1; }
  size = ftell(f);
  if (size <= (long)TRAILER_SIZE) { fclose(f); return -1; }
  rewind(f);

  g_image = (unsigned char *)malloc((size_t)size);
  if (!g_image) { fclose(f); return -1; }
  if (fread(g_image, 1, (size_t)size, f) != (size_t)size) {
    fclose(f);
    free(g_image);
    g_image = NULL;
    return -1;
  }
  fclose(f);
  g_image_size = (unsigned long)size;

  trailer = g_image + g_image_size - TRAILER_SIZE;
  if (memcmp(trailer, TRAILER_MAGIC, 8) != 0) return -2;

  index_offset = rd32(trailer + 8);
  count = rd32(trailer + 12);
  payload_bytes = rd32(trailer + 16);
  if (count == 0 || count > MAX_ENTRIES) return -2;
  if (index_offset >= g_image_size) return -2;
  if (index_offset + (unsigned long)payload_bytes + TRAILER_SIZE > g_image_size) return -2;

  g_entries = (entry_t *)calloc(count, sizeof(entry_t));
  if (!g_entries) return -1;

  pos = index_offset;
  for (i = 0; i < count; i++) {
    unsigned int data_size, path_len;
    char *path;
    if (pos + 6 > g_image_size) return -2;
    data_size = rd32(g_image + pos);
    path_len = rd16(g_image + pos + 4);
    pos += 6;
    if (path_len == 0 || pos + path_len > g_image_size) return -2;
    path = (char *)malloc((size_t)path_len + 1);
    if (!path) return -1;
    memcpy(path, g_image + pos, path_len);
    path[path_len] = '\0';
    pos += path_len;
    if (pos + data_size > g_image_size) return -2;
    g_entries[i].path = path;
    g_entries[i].data = g_image + pos;
    g_entries[i].size = (unsigned long)data_size;
    pos += data_size;
  }
  g_entry_count = (int)count;
  return 0;
}

static const entry_t *find_entry(const char *path) {
  int i;
  for (i = 0; i < g_entry_count; i++) {
    if (strcmp(g_entries[i].path, path) == 0) return &g_entries[i];
  }
  return NULL;
}

/* ------------------------------------------------------------------- http */

static const char *content_type(const char *path) {
  if (ends_with_ci(path, ".html") || ends_with_ci(path, ".htm")) return "text/html; charset=utf-8";
  if (ends_with_ci(path, ".js") || ends_with_ci(path, ".mjs")) return "text/javascript; charset=utf-8";
  if (ends_with_ci(path, ".css")) return "text/css; charset=utf-8";
  if (ends_with_ci(path, ".json") || ends_with_ci(path, ".map")) return "application/json; charset=utf-8";
  if (ends_with_ci(path, ".svg")) return "image/svg+xml";
  if (ends_with_ci(path, ".png")) return "image/png";
  if (ends_with_ci(path, ".jpg") || ends_with_ci(path, ".jpeg")) return "image/jpeg";
  if (ends_with_ci(path, ".gif")) return "image/gif";
  if (ends_with_ci(path, ".ico")) return "image/x-icon";
  if (ends_with_ci(path, ".ogg") || ends_with_ci(path, ".oga")) return "audio/ogg";
  if (ends_with_ci(path, ".mp3")) return "audio/mpeg";
  if (ends_with_ci(path, ".wav")) return "audio/wav";
  if (ends_with_ci(path, ".m4a") || ends_with_ci(path, ".aac")) return "audio/mp4";
  if (ends_with_ci(path, ".woff2")) return "font/woff2";
  if (ends_with_ci(path, ".woff")) return "font/woff";
  if (ends_with_ci(path, ".ttf")) return "font/ttf";
  if (ends_with_ci(path, ".txt") || ends_with_ci(path, ".md")) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

static void send_all(sock_t s, const char *buf, size_t len) {
  size_t sent = 0;
  while (sent < len) {
    int r = send(s, buf + sent, (int)(len - sent), 0);
    if (r <= 0) return;
    sent += (size_t)r;
  }
}

static void send_status(sock_t s, const char *status, const char *body) {
  char head[256];
  int n = snprintf(head, sizeof head,
                   "HTTP/1.1 %s\r\n"
                   "Content-Type: text/plain; charset=utf-8\r\n"
                   "Content-Length: %u\r\n"
                   "Cache-Control: no-store\r\n"
                   "Connection: close\r\n\r\n",
                   status, (unsigned)strlen(body));
  send_all(s, head, (size_t)n);
  send_all(s, body, strlen(body));
}

/* URL decode in place; returns 1 when the result looks usable. */
static int decode_path(const char *src, char *dst, size_t cap) {
  size_t o = 0;
  while (*src && o + 1 < cap) {
    unsigned char c = (unsigned char)*src++;
    if (c == '%' && src[0] && src[1]) {
      int hi, lo;
      char a = src[0], b = src[1];
      hi = (a >= '0' && a <= '9') ? a - '0' : (a >= 'a' && a <= 'f') ? a - 'a' + 10 : (a >= 'A' && a <= 'F') ? a - 'A' + 10 : -1;
      lo = (b >= '0' && b <= '9') ? b - '0' : (b >= 'a' && b <= 'f') ? b - 'a' + 10 : (b >= 'A' && b <= 'F') ? b - 'A' + 10 : -1;
      if (hi < 0 || lo < 0) return 0;
      dst[o++] = (char)(hi * 16 + lo);
      src += 2;
    } else if (c == '?') {
      break;
    } else {
      dst[o++] = (char)c;
    }
  }
  dst[o] = '\0';
  return o > 0;
}

static void handle_client(sock_t c) {
  char req[4096];
  char method[8];
  char target[2048];
  char path[2048];
  const entry_t *ent;
  const char *range;
  unsigned long long start = 0, end = 0;
  int partial = 0, head_only = 0, n, i;
  char head[512];
  int head_len;

  n = recv(c, req, (int)sizeof(req) - 1, 0);
  if (n <= 0) return;
  req[n] = '\0';

  method[0] = '\0';
  target[0] = '\0';
  if (sscanf(req, "%7s %2047s", method, target) != 2) {
    send_status(c, "400 Bad Request", "bad request\n");
    return;
  }
  if (ci_eq(method, "HEAD")) head_only = 1;
  else if (!ci_eq(method, "GET")) {
    send_status(c, "405 Method Not Allowed", "only GET is supported\n");
    return;
  }

  if (!decode_path(target, path, sizeof path)) {
    send_status(c, "400 Bad Request", "bad path\n");
    return;
  }
  if (path[0] != '/') {
    send_status(c, "400 Bad Request", "bad path\n");
    return;
  }
  if (strcmp(path, "/") == 0) strcpy(path, "/index.html");

  /* bundle entries are stored without the leading slash, e.g. "js/main.js" */
  ent = find_entry(path + 1);
  if (!ent) {
    send_status(c, "404 Not Found", "404 - this file is not part of the bundled game\n");
    return;
  }

  end = (unsigned long long)ent->size - 1;
  range = NULL;
  for (i = 0; i + 6 < n; i++) {
    if ((req[i] == 'R' || req[i] == 'r') && ci_prefix(req + i + 1, "ange:")) { range = req + i; break; }
  }
  if (range && ent->size > 0) {
    const char *p = strchr(range, '=');
    if (p) {
      unsigned long long a = 0, b = 0;
      int have_a = 0, have_b = 0;
      p++;
      while (*p >= '0' && *p <= '9') { a = a * 10 + (unsigned long long)(*p - '0'); p++; have_a = 1; }
      if (*p == '-') {
        p++;
        while (*p >= '0' && *p <= '9') { b = b * 10 + (unsigned long long)(*p - '0'); p++; have_b = 1; }
      }
      if (have_a) {
        start = a;
        end = have_b && b < (unsigned long long)ent->size ? b : (unsigned long long)ent->size - 1;
        if (start <= end && start < (unsigned long long)ent->size) partial = 1;
        else { send_status(c, "416 Range Not Satisfiable", "bad range\n"); return; }
      }
    }
  }

  if (partial) {
    head_len = snprintf(head, sizeof head,
                        "HTTP/1.1 206 Partial Content\r\n"
                        "Content-Type: %s\r\n"
                        "Content-Length: %llu\r\n"
                        "Accept-Ranges: bytes\r\n"
                        "Content-Range: bytes %llu-%llu/%llu\r\n"
                        "Cache-Control: no-store\r\n"
                        "Connection: close\r\n\r\n",
                        content_type(ent->path),
                        (unsigned long long)(end - start + 1),
                        start, end, (unsigned long long)ent->size);
  } else {
    head_len = snprintf(head, sizeof head,
                        "HTTP/1.1 200 OK\r\n"
                        "Content-Type: %s\r\n"
                        "Content-Length: %llu\r\n"
                        "Accept-Ranges: bytes\r\n"
                        "Cache-Control: no-store\r\n"
                        "Connection: close\r\n\r\n",
                        content_type(ent->path),
                        (unsigned long long)ent->size);
  }

  send_all(c, head, (size_t)head_len);
  if (!head_only && ent->size > 0) {
    unsigned long long from = start;
    unsigned long long to = partial ? end : (unsigned long long)ent->size - 1;
    if (to >= from) send_all(c, (const char *)ent->data + (size_t)from, (size_t)(to - from + 1));
  }
}

/* Opens the socket on 127.0.0.1 and stores the chosen port in g_port. */
static int server_open(void) {
  struct sockaddr_in addr;
  int addr_len = (int)sizeof addr;

  g_server = socket(AF_INET, SOCK_STREAM, 0);
  if (g_server == SOCK_BAD) return -1;

  memset(&addr, 0, sizeof addr);
  addr.sin_family = AF_INET;
  addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
  addr.sin_port = 0;
  if (bind(g_server, (struct sockaddr *)&addr, sizeof addr) != 0) return -2;
  if (listen(g_server, 16) != 0) return -3;
  if (getsockname(g_server, (struct sockaddr *)&addr, (socklen_t *)&addr_len) != 0) return -4;

  g_port = (int)ntohs(addr.sin_port);
  return 0;
}

static void server_loop(void) {
  for (;;) {
    sock_t client = accept(g_server, NULL, NULL);
    if (client == SOCK_BAD) continue;
    handle_client(client);
    SOCK_CLOSE(client);
  }
}

/* ======================================================================== *
 *  Windows: native window with a WebView2 control
 * ======================================================================== */

#ifdef _WIN32

/* COM objects are opaque here: the few calls we need are made through their
 * vtable slot numbers, which keeps the declarations short and avoids shipping
 * the whole WebView2 SDK header set. */
#define VFN(obj, index, type) ((type)(((void **)*(void ***)(obj))[index]))

typedef HRESULT(STDMETHODCALLTYPE *Fn_CreateController)(void *, HWND, void *);
typedef HRESULT(STDMETHODCALLTYPE *Fn_PutBounds)(void *, RECT);
typedef HRESULT(STDMETHODCALLTYPE *Fn_PutVisible)(void *, BOOL);
typedef HRESULT(STDMETHODCALLTYPE *Fn_GetWebView)(void *, void **);
typedef HRESULT(STDMETHODCALLTYPE *Fn_Navigate)(void *, LPCWSTR);
/* WebView2's own loader (WebView2Loader.dll) ends up calling this export of
 * EmbeddedBrowserWebView.dll: (checkRunningInstance, runtimeType, userDataFolder,
 * environmentOptions, handler), runtimeType 0 = evergreen runtime. */
typedef HRESULT(STDMETHODCALLTYPE *Fn_CreateEnvInternal)(BOOL, int, LPCWSTR, void *, void *);

/* vtable slot numbers (WebView2 order: IUnknown first, then the properties) */
#define SLOT_ENV_CREATE_CONTROLLER 3
#define SLOT_CTRL_PUT_IS_VISIBLE 4
#define SLOT_CTRL_PUT_BOUNDS 6
#define SLOT_CTRL_GET_WEBVIEW 25
#define SLOT_WEBVIEW_NAVIGATE 5

typedef struct {
  void **vtable;
  LONG refs;
  int kind; /* 1 = environment ready, 2 = controller ready */
} Handler;

static void *g_env = NULL;
static void *g_controller = NULL;
static void *g_webview = NULL;
static HWND g_hwnd = NULL;
static int g_webview_failed = 0;
static int g_fallback_done = 0;
static char g_url[64];

static HANDLE g_done_event = NULL; /* signalled once the controller exists */

static HRESULT STDMETHODCALLTYPE handler_QueryInterface(void *self, const IID *riid, void **out);
static ULONG STDMETHODCALLTYPE handler_AddRef(void *self);
static ULONG STDMETHODCALLTYPE handler_Release(void *self);

static HRESULT STDMETHODCALLTYPE handler_QueryInterface(void *self, const IID *riid, void **out) {
  (void)riid;
  if (!out) return E_POINTER;
  *out = self;
  handler_AddRef(self);
  return S_OK;
}

static ULONG STDMETHODCALLTYPE handler_AddRef(void *self) {
  return (ULONG)InterlockedIncrement(&((Handler *)self)->refs);
}

static ULONG STDMETHODCALLTYPE handler_Release(void *self) {
  LONG left = InterlockedDecrement(&((Handler *)self)->refs);
  if (left == 0) free(self);
  return (ULONG)left;
}

static void resize_webview(HWND hwnd) {
  RECT rc;
  if (!g_controller) return;
  GetClientRect(hwnd, &rc);
  VFN(g_controller, SLOT_CTRL_PUT_BOUNDS, Fn_PutBounds)(g_controller, rc);
}

static void open_in_browser_fallback(const wchar_t *why) {
  wchar_t wurl[128];
  if (g_fallback_done) return;
  g_fallback_done = 1;

  if (MultiByteToWideChar(CP_UTF8, 0, g_url, -1, wurl, 128) > 0) {
    ShellExecuteW(NULL, L"open", wurl, NULL, NULL, SW_SHOWNORMAL);
  }
  if (g_hwnd) SetWindowTextW(g_hwnd, L"BAND HERO - игра открыта в браузере, не закрывай это окно");
  MessageBoxW(g_hwnd,
              L"Игра открыта в браузере.\n\n"
              L"Не закрывай это окно, пока играешь: в нём работает сервер игры.\n\n"
              L"Отдельное окно недоступно, потому что в системе нет компонента "
              L"WebView2 (он ставится вместе с Microsoft Edge). Если нужен режим "
              L"без браузера — поставь «Microsoft Edge WebView2 Runtime» с сайта Microsoft.",
              L"BAND HERO", MB_OK | MB_ICONINFORMATION);
  (void)why;
}

static HRESULT STDMETHODCALLTYPE invoke_controller_ready(void *self, HRESULT hr, void *controller) {
  Handler *h = (Handler *)self;
  RECT rc;

  if (SUCCEEDED(hr) && controller) {
    g_controller = controller;
    VFN(g_controller, SLOT_CTRL_PUT_IS_VISIBLE, Fn_PutVisible)(g_controller, TRUE);
    GetClientRect(g_hwnd, &rc);
    VFN(g_controller, SLOT_CTRL_PUT_BOUNDS, Fn_PutBounds)(g_controller, rc);
    if (SUCCEEDED(VFN(g_controller, SLOT_CTRL_GET_WEBVIEW, Fn_GetWebView)(g_controller, &g_webview)) && g_webview) {
      wchar_t wurl[128];
      MultiByteToWideChar(CP_UTF8, 0, g_url, -1, wurl, 128);
      VFN(g_webview, SLOT_WEBVIEW_NAVIGATE, Fn_Navigate)(g_webview, wurl);
    }
    if (g_done_event) SetEvent(g_done_event);
  } else {
    g_webview_failed = 1;
    if (g_done_event) SetEvent(g_done_event);
  }

  handler_Release(h);
  return S_OK;
}

static HRESULT STDMETHODCALLTYPE invoke_env_ready(void *self, HRESULT hr, void *env) {
  Handler *h = (Handler *)self;
  static void *controller_vtable[4] = {
      (void *)handler_QueryInterface, (void *)handler_AddRef,
      (void *)handler_Release, (void *)invoke_controller_ready};

  if (SUCCEEDED(hr) && env) {
    Handler *next = (Handler *)calloc(1, sizeof(Handler));
    g_env = env;
    if (next) {
      next->vtable = controller_vtable;
      next->refs = 1;
      next->kind = 2;
      VFN(g_env, SLOT_ENV_CREATE_CONTROLLER, Fn_CreateController)(g_env, g_hwnd, next);
    } else {
      g_webview_failed = 1;
      if (g_done_event) SetEvent(g_done_event);
    }
  } else {
    g_webview_failed = 1;
    if (g_done_event) SetEvent(g_done_event);
  }

  handler_Release(h);
  return S_OK;
}

static void *g_env_handler_vtable[4] = {
    (void *)handler_QueryInterface, (void *)handler_AddRef,
    (void *)handler_Release, (void *)invoke_env_ready};

/* Finds EmbeddedBrowserWebView.dll of the installed WebView2 runtime. */
static int find_webview2(wchar_t *out, size_t cap) {
  static const wchar_t *bases[] = {
      L"%LOCALAPPDATA%\\Microsoft\\EdgeWebView\\Application",
      L"%ProgramFiles(x86)%\\Microsoft\\EdgeWebView\\Application",
      L"%ProgramFiles%\\Microsoft\\EdgeWebView\\Application",
  };
  static const wchar_t *rest = L"\\EBWebView\\x64\\EmbeddedBrowserWebView.dll";
  wchar_t expanded[512];
  int b;

  for (b = 0; b < (int)(sizeof bases / sizeof bases[0]); b++) {
    WIN32_FIND_DATAW fd;
    HANDLE find;
    wchar_t pattern[600];
    wchar_t best[64];
    int have_best = 0;

    if (!ExpandEnvironmentStringsW(bases[b], expanded, 512)) continue;
    _snwprintf(pattern, 600, L"%ls\\*", expanded);
    find = FindFirstFileW(pattern, &fd);
    if (find == INVALID_HANDLE_VALUE) continue;
    do {
      if (!(fd.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY)) continue;
      if (fd.cFileName[0] == L'.') continue;
      if (!have_best) {
        wcscpy(best, fd.cFileName);
        have_best = 1;
      }
    } while (FindNextFileW(find, &fd));
    FindClose(find);

    if (have_best) {
      FILE *probe;
      _snwprintf(out, cap, L"%ls\\%ls%ls", expanded, best, rest);
      probe = _wfopen(out, L"rb");
      if (probe) {
        fclose(probe);
        return 1;
      }
    }
  }
  return 0;
}

static int start_webview(void) {
  wchar_t dll_path[1024];
  wchar_t user_data[1024];
  HMODULE lib;
  Fn_CreateEnvInternal create_env;
  Handler *handler;

  if (!find_webview2(dll_path, 1024)) return -1;

  lib = LoadLibraryW(dll_path);
  if (!lib) return -2;

  create_env = (Fn_CreateEnvInternal)GetProcAddress(lib, "CreateWebViewEnvironmentWithOptionsInternal");
  if (!create_env) {
    FreeLibrary(lib);
    return -3;
  }

  if (!ExpandEnvironmentStringsW(L"%LOCALAPPDATA%\\BAND HERO\\WebView2", user_data, 1024))
    wcscpy(user_data, L"BAND HERO-webview2");

  g_done_event = CreateEventW(NULL, TRUE, FALSE, NULL);

  handler = (Handler *)calloc(1, sizeof(Handler));
  if (!handler) return -4;
  handler->vtable = g_env_handler_vtable;
  handler->refs = 1;
  handler->kind = 1;

  if (FAILED(create_env(TRUE, 0, user_data, NULL, handler))) {
    handler_Release(handler);
    return -5;
  }
  return 0;
}

static LRESULT CALLBACK window_proc(HWND hwnd, UINT msg, WPARAM wparam, LPARAM lparam) {
  switch (msg) {
    case WM_SIZE:
      resize_webview(hwnd);
      return 0;
    case WM_SETFOCUS:
      if (g_controller) VFN(g_controller, SLOT_CTRL_PUT_IS_VISIBLE, Fn_PutVisible)(g_controller, TRUE);
      return 0;
    case WM_TIMER:
      if (wparam == 1) {
        KillTimer(hwnd, 1);
        if (!g_controller) open_in_browser_fallback(L"timeout");
      }
      return 0;
    case WM_CLOSE:
      DestroyWindow(hwnd);
      return 0;
    case WM_DESTROY:
      PostQuitMessage(0);
      return 0;
    default:
      break;
  }
  return DefWindowProcW(hwnd, msg, wparam, lparam);
}

static unsigned __stdcall server_thread(void *unused) {
  (void)unused;
  if (server_open() == 0) server_loop();
  return 0;
}

int WINAPI WinMain(HINSTANCE instance, HINSTANCE prev, LPSTR cmdline, int show) {
  WSADATA wsa;
  WNDCLASSEXW wc;
  MSG msg;
  HANDLE thread;
  int waited = 0;
  int rc;

  (void)prev;
  (void)cmdline;
  (void)show;

  SetProcessDPIAware();

  if (WSAStartup(MAKEWORD(2, 2), &wsa) != 0) {
    MessageBoxW(NULL, L"Не удалось инициализировать сеть (Winsock).", L"BAND HERO", MB_ICONERROR);
    return 1;
  }

  rc = load_game(NULL);
  if (rc != 0) {
    MessageBoxW(NULL,
                L"Не удалось прочитать встроенную игру: файл повреждён.\n"
                L"Скачайте BAND HERO.exe заново.",
                L"BAND HERO", MB_ICONERROR);
    return 1;
  }

  thread = (HANDLE)_beginthreadex(NULL, 0, server_thread, NULL, 0, NULL);
  if (!thread) {
    MessageBoxW(NULL, L"Не удалось запустить встроенный сервер.", L"BAND HERO", MB_ICONERROR);
    return 1;
  }

  while (g_port == 0 && waited < 100) {
    Sleep(20);
    waited++;
  }
  if (g_port == 0) {
    MessageBoxW(NULL, L"Не удалось занять локальный порт.", L"BAND HERO", MB_ICONERROR);
    return 1;
  }
  snprintf(g_url, sizeof g_url, "http://127.0.0.1:%d/", g_port);

  CoInitializeEx(NULL, COINIT_APARTMENTTHREADED);
  OleInitialize(NULL);

  memset(&wc, 0, sizeof wc);
  wc.cbSize = sizeof wc;
  wc.lpfnWndProc = window_proc;
  wc.hInstance = instance;
  wc.hCursor = LoadCursorW(NULL, (LPCWSTR)IDC_ARROW);
  wc.hbrBackground = CreateSolidBrush(RGB(8, 7, 12));
  wc.lpszClassName = L"BandHeroWindow";
  if (!RegisterClassExW(&wc)) {
    MessageBoxW(NULL, L"Не удалось создать окно.", L"BAND HERO", MB_ICONERROR);
    return 1;
  }

  g_hwnd = CreateWindowExW(0, L"BandHeroWindow", L"BAND HERO",
                           WS_OVERLAPPEDWINDOW,
                           CW_USEDEFAULT, CW_USEDEFAULT, 1280, 800,
                           NULL, NULL, instance, NULL);
  if (!g_hwnd) {
    MessageBoxW(NULL, L"Не удалось создать окно.", L"BAND HERO", MB_ICONERROR);
    return 1;
  }

  ShowWindow(g_hwnd, SW_SHOWMAXIMIZED);
  UpdateWindow(g_hwnd);

  if (start_webview() == 0) {
    SetTimer(g_hwnd, 1, 12000, NULL);
  } else {
    g_webview_failed = 1;
  }

  /* Fallback: no WebView2 at all -> default browser. */
  if (g_webview_failed) open_in_browser_fallback(L"no-webview2");

  while (GetMessageW(&msg, NULL, 0, 0) > 0) {
    TranslateMessage(&msg);
    DispatchMessageW(&msg);
  }

  if (g_controller) {
    Fn_PutVisible hide = VFN(g_controller, SLOT_CTRL_PUT_IS_VISIBLE, Fn_PutVisible);
    hide(g_controller, FALSE);
  }
  WSACleanup();
  return 0;
}

#else /* ------------------------------------------------------------ POSIX ---- */

int main(int argc, char **argv) {
  int rc;
  char url[64];

  rc = load_game(argc > 0 ? argv[0] : "");
  if (rc != 0) {
    fprintf(stderr, "could not read the bundled game (%d)\n", rc);
    return 1;
  }
  if (server_open() != 0) {
    fprintf(stderr, "could not bind 127.0.0.1\n");
    return 1;
  }
  snprintf(url, sizeof url, "http://127.0.0.1:%d/", g_port);
  printf("\n  BAND HERO\n");
  printf("  ------------------------------------------------------------\n");
  printf("  serving %d files from the executable\n", g_entry_count);
  printf("  game address:  %s\n", url);
  printf("  ------------------------------------------------------------\n\n");
  fflush(stdout);
  server_loop();
  return 0;
}

#endif
