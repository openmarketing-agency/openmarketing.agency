variable "OMA_SOURCE_REVISION" {}
variable "OMA_STACK_VERSION" {}
variable "OMA_CLI_VERSION" {}
variable "OMA_NODE_IMAGE" {}
variable "OMA_BUN_IMAGE" {}
variable "OMA_AGENT_BASE" {}
variable "OMA_OUTER_IMAGE" {}
variable "OMA_BUILD_PLATFORM" {}
variable "OMA_IMAGE_OUTPUT" {}
variable "OMA_CONSOLE_BUNDLE" { default = "." }

target "agent" {
  context = "oma-agent"
  dockerfile = "../oma/Dockerfile.agent"
  contexts = { agent-build = "oma" }
  args = { AGENT_BASE = OMA_AGENT_BASE }
  target = "runtime"
  platforms = [OMA_BUILD_PLATFORM]
}

target "outer" {
  context = "."
  dockerfile = "oma/Dockerfile"
  contexts = { agent-source = "target:agent" }
  args = {
    OMA_SOURCE_REVISION = OMA_SOURCE_REVISION
    OMA_STACK_VERSION = OMA_STACK_VERSION
    OMA_CLI_VERSION = OMA_CLI_VERSION
    OMA_NODE_IMAGE = OMA_NODE_IMAGE
    BUN_IMAGE = OMA_BUN_IMAGE
  }
  platforms = [OMA_BUILD_PLATFORM]
  tags = [OMA_OUTER_IMAGE]
  output = [OMA_IMAGE_OUTPUT]
}

target "dev" {
  inherits = ["outer"]
  target = "dev"
}

target "production" {
  inherits = ["outer"]
  target = "production"
  contexts = { console-bundle = OMA_CONSOLE_BUNDLE }
}
