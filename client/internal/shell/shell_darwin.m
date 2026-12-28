// macOS 的窗口：一个 NSWindow 里放一个 WKWebView。
// 系统的网页控件默认不管这些事，都要自己接：页面的提示框（alert / confirm / prompt）、选文件上传、下载文件、新开窗口、编辑菜单（没有它就不能复制粘贴）。
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <UniformTypeIdentifiers/UniformTypeIdentifiers.h>
#include "shell_darwin.h"

extern void rtqenMenu(char *id);

@interface RTApp : NSObject <NSApplicationDelegate, NSWindowDelegate, WKUIDelegate, WKNavigationDelegate, WKDownloadDelegate>
@property(strong) NSWindow *window;
@property(strong) WKWebView *web;
@property(strong) NSString *origin;
@property(strong) NSString *title;
@property(strong) NSMutableArray<NSWindow *> *extraWindows;
@end

static RTApp *app;

static NSString *str(const char *s) { return s ? [NSString stringWithUTF8String:s] : @""; }

@implementation RTApp

// ---------- 判断一个地址是不是本机入口自己的 ----------
- (BOOL)isOwn:(NSURL *)url {
    if (!url) return YES;
    NSString *scheme = url.scheme.lowercaseString;
    if ([scheme isEqualToString:@"about"] || [scheme isEqualToString:@"blob"] || [scheme isEqualToString:@"data"]) return YES;
    NSString *o = [NSString stringWithFormat:@"%@://%@", scheme, url.host ?: @""];
    if (url.port) o = [o stringByAppendingFormat:@":%@", url.port];
    return [o isEqualToString:self.origin];
}

- (NSWindow *)windowOf:(WKWebView *)webView { return webView.window ?: self.window; }

// ---------- 窗口 ----------
- (WKWebView *)makeWebView:(WKWebViewConfiguration *)config frame:(NSRect)frame {
    WKWebView *v = [[WKWebView alloc] initWithFrame:frame configuration:config];
    v.UIDelegate = self;
    v.navigationDelegate = self;
    v.allowsBackForwardNavigationGestures = NO;
    v.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    return v;
}

- (NSWindow *)makeWindow:(NSRect)frame {
    NSWindow *w = [[NSWindow alloc] initWithContentRect:frame
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable
        backing:NSBackingStoreBuffered defer:NO];
    w.releasedWhenClosed = NO;
    w.minSize = NSMakeSize(900, 600);
    w.delegate = self;
    return w;
}

- (void)applicationDidFinishLaunching:(NSNotification *)n {
    [NSApp activateIgnoringOtherApps:YES];
}

- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender { return YES; }

- (void)windowWillClose:(NSNotification *)n {
    NSWindow *w = n.object;
    if (w == self.window) {
        for (NSWindow *x in [self.extraWindows copy]) [x close];
    } else {
        [self.extraWindows removeObject:w];
    }
}

// ---------- 菜单 ----------
- (void)menuRetry:(id)sender { rtqenMenu("retry"); }
- (void)menuAbout:(id)sender { rtqenMenu("about"); }
- (void)menuSync:(id)sender { rtqenMenu("sync"); }
- (void)menuGuide:(id)sender { rtqenMenu("guide"); }
- (void)menuForget:(id)sender {
    NSAlert *a = [NSAlert new];
    a.messageText = @"退出这台电脑的登录？";
    a.informativeText = @"这台电脑上存的钥匙会删掉。下次打开要重新用账号和口令登录。";
    [a addButtonWithTitle:@"退出登录"];
    [a addButtonWithTitle:@"取消"];
    [a beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse r) {
        if (r == NSAlertFirstButtonReturn) rtqenMenu("forget");
    }];
}
- (void)menuReload:(id)sender { [self.web reload]; }
- (void)menuHome:(id)sender { [self.web loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:[self.origin stringByAppendingString:@"/"]]]]; }
- (void)menuZoomIn:(id)sender { self.web.pageZoom = MIN(self.web.pageZoom + 0.1, 2.0); }
- (void)menuZoomOut:(id)sender { self.web.pageZoom = MAX(self.web.pageZoom - 0.1, 0.5); }
- (void)menuZoomReset:(id)sender { self.web.pageZoom = 1.0; }

- (NSMenuItem *)item:(NSString *)title action:(SEL)action key:(NSString *)key target:(id)target {
    NSMenuItem *it = [[NSMenuItem alloc] initWithTitle:title action:action keyEquivalent:key];
    it.target = target;
    return it;
}

- (void)buildMenu {
    NSMenu *bar = [NSMenu new];

    NSMenuItem *appItem = [NSMenuItem new];
    NSMenu *appMenu = [NSMenu new];
    [appMenu addItem:[self item:[@"关于 " stringByAppendingString:self.title] action:@selector(menuAbout:) key:@"" target:self]];
    [appMenu addItem:[NSMenuItem separatorItem]];
    [appMenu addItem:[self item:@"本地同步…" action:@selector(menuSync:) key:@"" target:self]];
    [appMenu addItem:[self item:@"重新连接" action:@selector(menuRetry:) key:@"" target:self]];
    [appMenu addItem:[self item:@"退出这台电脑的登录…" action:@selector(menuForget:) key:@"" target:self]];
    [appMenu addItem:[NSMenuItem separatorItem]];
    [appMenu addItem:[self item:[@"隐藏 " stringByAppendingString:self.title] action:@selector(hide:) key:@"h" target:NSApp]];
    [appMenu addItem:[self item:[@"退出 " stringByAppendingString:self.title] action:@selector(terminate:) key:@"q" target:NSApp]];
    appItem.submenu = appMenu;
    [bar addItem:appItem];

    NSMenuItem *editItem = [NSMenuItem new];
    NSMenu *edit = [[NSMenu alloc] initWithTitle:@"编辑"];
    [edit addItem:[self item:@"撤销" action:@selector(undo:) key:@"z" target:nil]];
    NSMenuItem *redo = [self item:@"重做" action:@selector(redo:) key:@"z" target:nil];
    redo.keyEquivalentModifierMask = NSEventModifierFlagCommand | NSEventModifierFlagShift;
    [edit addItem:redo];
    [edit addItem:[NSMenuItem separatorItem]];
    [edit addItem:[self item:@"剪切" action:@selector(cut:) key:@"x" target:nil]];
    [edit addItem:[self item:@"拷贝" action:@selector(copy:) key:@"c" target:nil]];
    [edit addItem:[self item:@"粘贴" action:@selector(paste:) key:@"v" target:nil]];
    [edit addItem:[self item:@"全选" action:@selector(selectAll:) key:@"a" target:nil]];
    editItem.submenu = edit;
    [bar addItem:editItem];

    NSMenuItem *viewItem = [NSMenuItem new];
    NSMenu *view = [[NSMenu alloc] initWithTitle:@"显示"];
    [view addItem:[self item:@"重新载入" action:@selector(menuReload:) key:@"r" target:self]];
    [view addItem:[self item:@"回到首页" action:@selector(menuHome:) key:@"" target:self]];
    [view addItem:[NSMenuItem separatorItem]];
    [view addItem:[self item:@"放大" action:@selector(menuZoomIn:) key:@"+" target:self]];
    [view addItem:[self item:@"缩小" action:@selector(menuZoomOut:) key:@"-" target:self]];
    [view addItem:[self item:@"实际大小" action:@selector(menuZoomReset:) key:@"0" target:self]];
    viewItem.submenu = view;
    [bar addItem:viewItem];

    NSMenuItem *winItem = [NSMenuItem new];
    NSMenu *win = [[NSMenu alloc] initWithTitle:@"窗口"];
    [win addItem:[self item:@"最小化" action:@selector(performMiniaturize:) key:@"m" target:nil]];
    [win addItem:[self item:@"缩放" action:@selector(performZoom:) key:@"" target:nil]];
    [win addItem:[self item:@"关闭" action:@selector(performClose:) key:@"w" target:nil]];
    winItem.submenu = win;
    [bar addItem:winItem];
    NSApp.windowsMenu = win;

    // 帮助：只有「使用教程」一项，打开的是公司系统网页里那套教程（和右上角的 ? 是同一个）
    NSMenuItem *helpItem = [NSMenuItem new];
    NSMenu *help = [[NSMenu alloc] initWithTitle:@"帮助"];
    [help addItem:[self item:@"使用教程" action:@selector(menuGuide:) key:@"" target:self]];
    helpItem.submenu = help;
    [bar addItem:helpItem];

    NSApp.mainMenu = bar;
}

// ---------- 页面的提示框 ----------
- (void)webView:(WKWebView *)webView runJavaScriptAlertPanelWithMessage:(NSString *)message
    initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(void))done {
    NSAlert *a = [NSAlert new];
    a.messageText = message ?: @"";
    [a addButtonWithTitle:@"好"];
    [a beginSheetModalForWindow:[self windowOf:webView] completionHandler:^(NSModalResponse r) { done(); }];
}

- (void)webView:(WKWebView *)webView runJavaScriptConfirmPanelWithMessage:(NSString *)message
    initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(BOOL))done {
    NSAlert *a = [NSAlert new];
    a.messageText = message ?: @"";
    [a addButtonWithTitle:@"确定"];
    [a addButtonWithTitle:@"取消"];
    [a beginSheetModalForWindow:[self windowOf:webView] completionHandler:^(NSModalResponse r) { done(r == NSAlertFirstButtonReturn); }];
}

- (void)webView:(WKWebView *)webView runJavaScriptTextInputPanelWithPrompt:(NSString *)prompt defaultText:(NSString *)text
    initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSString *))done {
    NSAlert *a = [NSAlert new];
    a.messageText = prompt ?: @"";
    NSTextField *field = [[NSTextField alloc] initWithFrame:NSMakeRect(0, 0, 300, 24)];
    field.stringValue = text ?: @"";
    a.accessoryView = field;
    [a addButtonWithTitle:@"确定"];
    [a addButtonWithTitle:@"取消"];
    a.window.initialFirstResponder = field;
    [a beginSheetModalForWindow:[self windowOf:webView] completionHandler:^(NSModalResponse r) {
        done(r == NSAlertFirstButtonReturn ? field.stringValue : nil);
    }];
}

// ---------- 选文件上传 ----------
- (void)webView:(WKWebView *)webView runOpenPanelWithParameters:(WKOpenPanelParameters *)p
    initiatedByFrame:(WKFrameInfo *)frame completionHandler:(void (^)(NSArray<NSURL *> *))done {
    NSOpenPanel *panel = [NSOpenPanel openPanel];
    panel.canChooseFiles = YES;
    panel.canChooseDirectories = p.allowsDirectories;
    panel.allowsMultipleSelection = p.allowsMultipleSelection;
    [panel beginSheetModalForWindow:[self windowOf:webView] completionHandler:^(NSModalResponse r) {
        done(r == NSModalResponseOK ? panel.URLs : nil);
    }];
}

// ---------- 新开窗口 ----------
// 页面要新开一个窗口（target=_blank、window.open）：自己的地址另开一个小窗口；外面的网站交给系统的浏览器
- (WKWebView *)webView:(WKWebView *)webView createWebViewWithConfiguration:(WKWebViewConfiguration *)config
    forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
    NSURL *url = action.request.URL;
    if (url && url.absoluteString.length > 0 && ![self isOwn:url]) {
        [[NSWorkspace sharedWorkspace] openURL:url];
        return nil;
    }
    // 页面说了要多大就多大（软件自己的「关于」是个小窗口），没说就和主窗口一样大、错开一点
    NSRect f = [self.window contentRectForFrameRect:NSOffsetRect(self.window.frame, 30, -30)];
    BOOL small = features.width != nil && features.height != nil;
    if (small) {
        CGFloat fw = features.width.doubleValue, fh = features.height.doubleValue;
        f = NSMakeRect(NSMidX(self.window.frame) - fw / 2, NSMidY(self.window.frame) - fh / 2, fw, fh);
    }
    NSWindow *w = [self makeWindow:f];
    if (small) w.minSize = NSMakeSize(320, 320);
    w.title = self.title;
    WKWebView *v = [self makeWebView:config frame:((NSView *)w.contentView).bounds];
    [w.contentView addSubview:v];
    [self.extraWindows addObject:w];
    [w makeKeyAndOrderFront:nil];
    return v;
}

- (void)webViewDidClose:(WKWebView *)webView {
    if (webView != self.web) [webView.window close];
}

// ---------- 链接和下载 ----------
- (void)webView:(WKWebView *)webView decidePolicyForNavigationAction:(WKNavigationAction *)action
    decisionHandler:(void (^)(WKNavigationActionPolicy))decide {
    if (action.shouldPerformDownload) { decide(WKNavigationActionPolicyDownload); return; }
    NSURL *url = action.request.URL;
    NSString *scheme = url.scheme.lowercaseString;
    BOOL mainFrame = action.targetFrame == nil || action.targetFrame.isMainFrame;
    if (mainFrame && ![self isOwn:url]) {
        // 外面的网站不在这个窗口里开
        if ([scheme isEqualToString:@"http"] || [scheme isEqualToString:@"https"] || [scheme isEqualToString:@"mailto"] || [scheme isEqualToString:@"tel"])
            [[NSWorkspace sharedWorkspace] openURL:url];
        decide(WKNavigationActionPolicyCancel);
        return;
    }
    decide(WKNavigationActionPolicyAllow);
}

- (void)webView:(WKWebView *)webView decidePolicyForNavigationResponse:(WKNavigationResponse *)response
    decisionHandler:(void (^)(WKNavigationResponsePolicy))decide {
    BOOL attachment = NO;
    if ([response.response isKindOfClass:[NSHTTPURLResponse class]]) {
        NSString *cd = [(NSHTTPURLResponse *)response.response valueForHTTPHeaderField:@"Content-Disposition"];
        attachment = cd && [cd.lowercaseString hasPrefix:@"attachment"];
    }
    if (attachment || !response.canShowMIMEType) { decide(WKNavigationResponsePolicyDownload); return; }
    decide(WKNavigationResponsePolicyAllow);
}

- (void)webView:(WKWebView *)webView navigationAction:(WKNavigationAction *)action didBecomeDownload:(WKDownload *)download {
    download.delegate = self;
}

- (void)webView:(WKWebView *)webView navigationResponse:(WKNavigationResponse *)response didBecomeDownload:(WKDownload *)download {
    download.delegate = self;
}

- (void)download:(WKDownload *)download decideDestinationUsingResponse:(NSURLResponse *)response
    suggestedFilename:(NSString *)name completionHandler:(void (^)(NSURL *))done {
    NSSavePanel *panel = [NSSavePanel savePanel];
    panel.nameFieldStringValue = name.length ? name : @"下载文件";
    panel.directoryURL = [[NSFileManager defaultManager] URLsForDirectory:NSDownloadsDirectory inDomains:NSUserDomainMask].firstObject;
    panel.canCreateDirectories = YES;
    NSWindow *w = download.webView ? [self windowOf:download.webView] : self.window;
    [panel beginSheetModalForWindow:w completionHandler:^(NSModalResponse r) {
        if (r != NSModalResponseOK || !panel.URL) { done(nil); return; }
        // 用户已经在面板里同意了覆盖：系统的下载遇到同名文件会直接失败，所以先把旧的删掉
        [[NSFileManager defaultManager] removeItemAtURL:panel.URL error:nil];
        done(panel.URL);
    }];
}

- (void)download:(WKDownload *)download didFailWithError:(NSError *)error resumeData:(NSData *)resumeData {
    if (error.code == NSURLErrorCancelled) return;
    NSAlert *a = [NSAlert new];
    a.messageText = @"下载失败";
    a.informativeText = error.localizedDescription ?: @"";
    [a addButtonWithTitle:@"好"];
    [a beginSheetModalForWindow:self.window completionHandler:nil];
}

// 网页进程被系统杀掉（内存紧张时会有）：重新载入，不然窗口是白的
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)webView { [webView reload]; }

@end

void rtqen_run(const char *title, const char *url, const char *origin, int debug) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
        app = [RTApp new];
        app.title = str(title);
        app.origin = str(origin);
        app.extraWindows = [NSMutableArray new];
        NSApp.delegate = app;
        [app buildMenu];

        NSRect screen = [NSScreen mainScreen].visibleFrame;
        CGFloat w = MIN(1440, screen.size.width - 80), h = MIN(900, screen.size.height - 60);
        NSRect frame = NSMakeRect(NSMidX(screen) - w / 2, NSMidY(screen) - h / 2, w, h);
        app.window = [app makeWindow:frame];
        app.window.title = app.title;
        [app.window setFrameAutosaveName:@"RTQENMain"]; // 记住上次的窗口大小和位置

        WKWebViewConfiguration *config = [WKWebViewConfiguration new];
        config.preferences.javaScriptCanOpenWindowsAutomatically = YES;
        if (@available(macOS 12.3, *)) config.preferences.elementFullscreenEnabled = YES;
        if (debug) [config.preferences setValue:@YES forKey:@"developerExtrasEnabled"];
        app.web = [app makeWebView:config frame:((NSView *)app.window.contentView).bounds];
        if (debug) {
            if (@available(macOS 13.3, *)) app.web.inspectable = YES;
        }
        [app.window.contentView addSubview:app.web];
        [app.web loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:str(url)]]];
        [app.window makeKeyAndOrderFront:nil];
        [NSApp run];
    }
}

void rtqen_eval(const char *js) {
    NSString *s = str(js);
    dispatch_async(dispatch_get_main_queue(), ^{
        [app.web evaluateJavaScript:s completionHandler:nil];
    });
}

void rtqen_set_title(const char *title) {
    NSString *s = str(title);
    dispatch_async(dispatch_get_main_queue(), ^{
        app.window.title = s;
    });
}

void rtqen_navigate(const char *url) {
    NSString *s = str(url);
    dispatch_async(dispatch_get_main_queue(), ^{
        [app.web loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:s]]];
    });
}

void rtqen_alert(const char *title, const char *text) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
        [NSApp activateIgnoringOtherApps:YES];
        NSAlert *a = [NSAlert new];
        a.messageText = str(title);
        a.informativeText = str(text);
        [a addButtonWithTitle:@"好"];
        [a runModal];
    }
}

// 让用户选一个文件夹。不能在窗口的线程上调（会等不到自己）。返回的字符串要调用的人释放；没选返回 NULL。
char *rtqen_choose_folder(const char *start) {
    __block NSString *result = nil;
    NSString *s = start ? str(start) : nil;
    dispatch_sync(dispatch_get_main_queue(), ^{
        NSOpenPanel *p = [NSOpenPanel openPanel];
        p.canChooseFiles = NO;
        p.canChooseDirectories = YES;
        p.canCreateDirectories = YES;
        p.allowsMultipleSelection = NO;
        p.prompt = @"放在这里";
        p.message = @"同步文件夹放在哪";
        if (s.length) p.directoryURL = [NSURL fileURLWithPath:s];
        if ([p runModal] == NSModalResponseOK) result = p.URL.path;
    });
    return result ? strdup(result.UTF8String) : NULL;
}
