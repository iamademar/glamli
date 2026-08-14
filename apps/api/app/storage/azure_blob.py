"""Azure Blob Storage backend. Authenticates via `DefaultAzureCredential`, which
resolves to the Container App's user-assigned managed identity in Azure (RBAC
"Storage Blob Data Contributor" — see infrastructure/main.bicep's `blobRoleApi`/
`blobRoleWorker` role assignments) and to `az login`'s credentials for local
testing against a real storage account. No connection string or account key is
ever used for Blob access — only the WEKA Azure Files SMB mount needs a key
(container-app-weka-api.bicep), because Container Apps volumes don't support
identity-based auth for Azure Files as of this writing.
"""

from __future__ import annotations

from azure.identity.aio import DefaultAzureCredential
from azure.storage.blob.aio import BlobServiceClient


class AzureBlobBackend:
    def __init__(self, account_url: str):
        self._account_url = account_url
        self._credential = DefaultAzureCredential()
        self._client = BlobServiceClient(account_url=account_url, credential=self._credential)

    async def save(self, container: str, key: str, data: bytes) -> str:
        blob_client = self._client.get_blob_client(container=container, blob=key)
        await blob_client.upload_blob(data, overwrite=True)
        return f"{self._account_url}/{container}/{key}"

    async def load(self, container: str, key: str) -> bytes:
        blob_client = self._client.get_blob_client(container=container, blob=key)
        downloader = await blob_client.download_blob()
        return await downloader.readall()
