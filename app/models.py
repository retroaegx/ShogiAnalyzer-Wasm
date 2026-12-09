from urllib.parse import urlsplit

import requests

REPOSITORY = "retroaegx/ShogiAnalyzer-Wasm"
REVISION = "8dc288af207582779e66b776f19154218bc78424"
FILES = ("nn.bin", "progress.bin")


def download_urls(token):
    headers = {
        "Accept": "application/vnd.github.object+json",
        "Authorization": f"Bearer {token}",
        "X-GitHub-Api-Version": "2022-11-28",
    }
    urls = {}
    with requests.Session() as github:
        for name in FILES:
            response = github.get(
                f"https://api.github.com/repos/{REPOSITORY}/contents/{name}",
                params={"ref": REVISION}, headers=headers, timeout=(3, 6), allow_redirects=False,
            )
            if response.status_code != 200:
                raise ValueError("GitHub did not return model metadata")
            url = response.json().get("download_url")
            if not isinstance(url, str):
                raise ValueError("Missing model URL")
            location = urlsplit(url)
            if (location.scheme != "https" or location.netloc != "raw.githubusercontent.com"
                    or location.path != f"/{REPOSITORY}/{REVISION}/{name}"):
                raise ValueError("Unexpected model URL")
            urls[name] = url
    return urls
