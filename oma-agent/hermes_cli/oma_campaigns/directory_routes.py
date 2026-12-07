"""Describe the reviewed directory delivery routes and their required verification flows."""

from dataclasses import dataclass
from importlib import import_module


@dataclass(frozen=True)
class DirectoryRoute:
    """The provider adapter and policy for an approved directory draft."""

    name: str
    module: str
    adapter: str
    verification: str
    copy: str = "plain"
    status_scope: str = "public"
    tagline_length: tuple[int, int] = (1, 160)
    verifies_badge: bool = False
    review_terms_url: str = ""
    # Composio toolkits the publisher must have connected; None keeps the Toolfound and Gmail defaults.
    # A route with an empty tuple checks its own connection when it runs.
    toolkits: tuple[str, ...] | None = None

    def provider_module(self):
        return import_module(f".{self.module}", __package__)

    def connect(self, home):
        return getattr(self.provider_module(), self.adapter)(home)


DIRECTORY_ROUTES = {
    "toolfound-mcp": DirectoryRoute("Toolfound", "directory_provider", "ToolfoundProvider", "domain-email"),
    "azn8": DirectoryRoute("AZN8", "directory_azn8", "AZN8Provider", "account-email", "tagline", "account"),
    "another-directory": DirectoryRoute("Another Directory", "directory_another", "AnotherDirectoryProvider",
                                         "badge", "structured", "content"),
    "curlship": DirectoryRoute("CurlShip", "directory_public_api", "CurlShipProvider", "none", "source"),
    "nowfound": DirectoryRoute("NowFound", "directory_public_api", "NowFoundProvider", "maker-email",
                               "tagline", "contact", (10, 140)),
    "awesome-tools": DirectoryRoute("Awesome Tools", "directory_awesome", "AwesomeToolsProvider",
                                   "badge", "structured", "content", verifies_badge=True),
    "saas-page": DirectoryRoute("SaaS Page", "directory_saaspage", "SaasPageProvider",
                               "api-key", "structured", "content"),
    "shapeless-directory": DirectoryRoute("Shapeless Directory", "directory_shapeless", "ShapelessDirectoryProvider",
                                         "badge", "structured", verifies_badge=True,
                                         review_terms_url="https://shapelessai.com/ai-tools/terms"),
    "feedmystartup": DirectoryRoute("FeedMyStartup", "directory_feedmystartup", "FeedMyStartupProvider",
                                    "editorial-email", "structured", "pinned-content"),
    "indielineup": DirectoryRoute("IndieLineup", "directory_browser", "IndieLineupProvider",
                                  "badge", "structured", "content"),
    "theaitoolsdir": DirectoryRoute("TheAIToolsDir", "directory_browser", "TheAIToolsDirProvider",
                                   "badge", "structured", "content"),
    "thedevtoolsdir": DirectoryRoute("TheDevToolsDir", "directory_browser", "TheDevToolsDirProvider",
                                    "badge", "structured", "content"),
    # Product launch boards with an API. Toolfound and SaaS Page above also take launches.
    "product-hunt": DirectoryRoute("Product Hunt", "launch_producthunt", "ProductHuntProvider",
                                   "launch", "structured", "launch", toolkits=()),
    "tinylaunch": DirectoryRoute("TinyLaunch", "launch_tinylaunch", "TinyLaunchProvider",
                                 "launch", "structured", "launch"),
}
