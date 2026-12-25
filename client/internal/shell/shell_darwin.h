#ifndef RTQEN_SHELL_DARWIN_H
#define RTQEN_SHELL_DARWIN_H
void rtqen_run(const char *title, const char *url, const char *origin, int debug);
void rtqen_eval(const char *js);
void rtqen_set_title(const char *title);
void rtqen_navigate(const char *url);
void rtqen_alert(const char *title, const char *text);
char *rtqen_choose_folder(const char *start);
#endif
