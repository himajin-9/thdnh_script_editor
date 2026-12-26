// One private stdin/stdout pipe pair and one named manual-reset event per run.
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <wchar.h>

static int valid_name(const wchar_t *name) {
    const wchar_t prefix[] = L"Local\\dnh-run-";
    size_t n = wcslen(prefix);
    if (wcsncmp(name, prefix, n) || wcslen(name + n) != 36) return 0;
    for (int i = 0; i < 36; ++i) {
        wchar_t c = name[n + i];
        if (i == 8 || i == 13 || i == 18 || i == 23) {
            if (c != L'-') return 0;
        } else if (!((c >= L'0' && c <= L'9') || (c >= L'a' && c <= L'f'))) return 0;
    }
    return 1;
}

static int send_byte(char c) {
    DWORD n;
    return WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), &c, 1, &n, NULL) && n == 1;
}

int wmain(int argc, wchar_t **argv) {
    if (argc != 2 || !valid_name(argv[1])) return 2;
    SetLastError(ERROR_SUCCESS);
    HANDLE event = CreateEventW(NULL, TRUE, FALSE, argv[1]);
    if (!event) return 3;
    if (GetLastError() == ERROR_ALREADY_EXISTS) {
        CloseHandle(event);
        return 4;
    }
    int result = 0;
    if (!send_byte('R')) result = 5;
    while (!result) {
        DWORD n;
        char command;
        if (!ReadFile(GetStdHandle(STD_INPUT_HANDLE), &command, 1, &n, NULL)) {
            if (GetLastError() != ERROR_BROKEN_PIPE) result = 5;
            break;
        }
        if (!n) break;
        if (command != 'S') { result = 2; break; }
        if (!SetEvent(event) || !send_byte('A')) result = 5;
    }
    CloseHandle(event);
    return result;
}
