const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
// Share only the dependency-free contract, not Next.js source or node_modules.
config.watchFolders = [path.resolve(__dirname, "../shared")];

// Defer screen/module evaluation until navigated to, cutting cold-start parse time.
config.transformer = {
  ...config.transformer,
  getTransformOptions: async () => ({
    transform: {
      experimentalImportSupport: false,
      inlineRequires: true,
    },
  }),
};

// Redirect barrel `lucide-react-native` imports inside mobile/src to our deep-import
// map so Metro bundles only the ~97 used icons instead of all 2,016 icons (~3 MB smaller OTA).
const lucideMapPath = path.resolve(__dirname, "src/lib/lucide-icons.ts");
const defaultResolveRequest = config.resolver.resolveRequest;
config.resolver = {
  ...config.resolver,
  resolveRequest(context, moduleName, platform) {
    if (
      moduleName === "lucide-react-native" &&
      context.originModulePath &&
      !context.originModulePath.includes("node_modules") &&
      path.resolve(context.originModulePath) !== lucideMapPath
    ) {
      return { filePath: lucideMapPath, type: "sourceFile" };
    }
    if (defaultResolveRequest) {
      return defaultResolveRequest(context, moduleName, platform);
    }
    return context.resolveRequest(context, moduleName, platform);
  },
};

module.exports = config;
