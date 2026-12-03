"""Drive API operations (listing, folder trees, downloads).

All calls are blocking; callers run them through a threadpool
(see drive_tokens.run_for_org).
"""

import io

from googleapiclient.http import MediaIoBaseDownload

FOLDER_MIME = "application/vnd.google-apps.folder"
MAX_GROUP_FOLDERS = 100
MAX_GROUP_DEPTH = 5

FILE_FIELDS = (
    "nextPageToken, files(id, name, mimeType, size, createdTime, "
    "modifiedTime, thumbnailLink, md5Checksum)"
)


class GoogleDriveService:
    """Thin wrapper so callers never touch the raw discovery object."""

    def __init__(self, service) -> None:
        self.service = service

    def download_files_bytes(self, file_id: str) -> bytes:
        """Download a file's bytes.

        Uses a per-request AuthorizedHttp transport: the shared
        service's single httplib2.Http socket is not thread-safe and
        concurrent downloads collide (SSLError WRONG_VERSION_NUMBER /
        read timeouts). next_chunk() has no http= kwarg, so the
        transport is set on the request itself. Risk: touches the
        private `_http.credentials`; revisit on a client-library
        upgrade.
        """
        import httplib2
        from google_auth_httplib2 import AuthorizedHttp

        request = self.service.files().get_media(
            fileId=file_id, supportsAllDrives=True
        )
        request.http = AuthorizedHttp(
            self.service._http.credentials, http=httplib2.Http()
        )
        buffer = io.BytesIO()
        downloader = MediaIoBaseDownload(buffer, request)
        done = False
        while not done:
            _, done = downloader.next_chunk()
        return buffer.getvalue()

    def get_folder_content_by_id_with_pagination(self, folder_id: str) -> list[dict]:
        """All files directly inside a folder (newest-modified first)."""
        files: list[dict] = []
        page_token = None
        while True:
            response = (
                self.service.files()
                .list(
                    q=f"'{folder_id}' in parents and trashed = false",
                    spaces="drive",
                    fields=FILE_FIELDS,
                    pageToken=page_token,
                    supportsAllDrives=True,
                    includeItemsFromAllDrives=True,
                    orderBy="modifiedTime desc",
                )
                .execute()
            )
            files.extend(response.get("files", []))
            page_token = response.get("nextPageToken")
            if not page_token:
                return files

    def get_folder_tree_with_groups(self, folder_id: str) -> list[dict]:
        """Root files plus files from sub-folders (BFS).

        Each sub-folder file carries `groupName` = the name of its
        top-level folder (used by receipt groups). Folders themselves
        are excluded from the result.
        """
        results = [
            entry
            for entry in self.get_folder_content_by_id_with_pagination(folder_id)
            if entry.get("mimeType") != FOLDER_MIME
        ]
        queue: list[tuple[str, str, int]] = []
        for entry in self.get_folder_content_by_id_with_pagination(folder_id):
            if entry.get("mimeType") == FOLDER_MIME:
                queue.append((entry["id"], entry.get("name") or "", 1))
        visited = 0
        while queue and visited < MAX_GROUP_FOLDERS:
            current_id, group_name, depth = queue.pop(0)
            visited += 1
            for entry in self.get_folder_content_by_id_with_pagination(current_id):
                if entry.get("mimeType") == FOLDER_MIME:
                    if depth < MAX_GROUP_DEPTH:
                        queue.append((entry["id"], group_name, depth + 1))
                    continue
                entry["groupName"] = group_name
                results.append(entry)
        return results

    def get_folder_content_by_path(self, folder_path: str) -> list[dict]:
        """Walk a `/`-separated folder path by name (dev helper)."""
        current_id = "root"
        for name in [part for part in folder_path.split("/") if part]:
            escaped = name.replace("\\", "\\\\").replace("'", "\\'")
            response = (
                self.service.files()
                .list(
                    q=f"name = '{escaped}' and '{current_id}' in parents "
                    "and trashed = false and mimeType = "
                    f"'{FOLDER_MIME}'",
                    spaces="drive",
                    fields="files(id, name)",
                    supportsAllDrives=True,
                    includeItemsFromAllDrives=True,
                )
                .execute()
            )
            matches = response.get("files", [])
            if not matches:
                raise FileNotFoundError(f"Folder not found: {name}")
            current_id = matches[0]["id"]
        return self.get_folder_content_by_id_with_pagination(current_id)
