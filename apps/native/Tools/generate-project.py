"""Write Tot.xcodeproj and its shared schemes from the source tree.

Run from anywhere: python3 apps/native/Tools/generate-project.py
The iOS app compiles every Swift file under Shared/ and iOS/. Adding or
moving a source file means rerunning this script before the next Xcode build.
"""
import hashlib
from pathlib import Path

root = Path(__file__).resolve().parents[1]


def ident(*parts):
    return hashlib.md5(':'.join(parts).encode()).hexdigest()[:24].upper()


def q(value):
    return '"' + value.replace('\\', '\\\\').replace('"', '\\"') + '"'


def settings(values):
    return '{ ' + ' '.join(f'{key if key.replace("_", "").isalnum() else q(key)} = {value if value.replace("_", "").replace(".", "").isalnum() else q(value)};' for key, value in values.items()) + ' }'


FILE_TYPES = {
    '.swift': 'sourcecode.swift', '.plist': 'text.plist.xml', '.xcprivacy': 'text.plist.xml',
    '.entitlements': 'text.plist.entitlements', '.xcconfig': 'text.xcconfig', '.txt': 'text',
    '.xcassets': 'folder.assetcatalog', '.ttf': 'file',
}

shared_sources = sorted(p.relative_to(root).as_posix() for p in (root / 'Shared').rglob('*.swift'))
tot_license = '../../LICENSE'
activity_attributes = 'LiveActivity/ProjectWorkAttributes.swift'
activity_files = [activity_attributes, 'LiveActivity/ProjectWorkWidget.swift', 'LiveActivity/Info.plist']
platforms = {
    'iOS': {
        'target': 'Tot iOS',
        'sources': sorted(p.relative_to(root).as_posix() for p in (root / 'iOS').rglob('*.swift')) + [activity_attributes],
        'resources': [tot_license, 'Shared/Resources/Assets.xcassets', 'Shared/Resources/PrivacyInfo.xcprivacy',
                      'Shared/Resources/Fonts/Inter-Regular.ttf', 'Shared/Resources/Fonts/Inter-Medium.ttf', 'Shared/Resources/Fonts/LICENSE.txt',
                      'Shared/Resources/Fonts/OpenMono-Regular.ttf', 'Shared/Resources/Fonts/OpenMono-Medium.ttf', 'Shared/Resources/Fonts/OpenMono-OFL.txt',
                      'Shared/Resources/Fonts/GeistMonoHighlight-OFL.txt', 'Shared/Resources/Fonts/LICENSE-gpu-lexer.txt',
                      'Shared/Upstream/T3-LICENSE.txt', 'Shared/Upstream/EnrichedMarkdown-LICENSE.txt', 'Shared/Upstream/Hugeicons-LICENSE.txt', 'Shared/Upstream/md4c-LICENSE.txt', 'iOS/Resources/Assets.xcassets'],
        'plain': ['iOS/Resources/Info.plist', 'iOS/Tot.entitlements'],
    },

}
plain_files = ['Config/Base.xcconfig'] + [f for p in platforms.values() for f in p['plain']]
test_sources = sorted(p.relative_to(root).as_posix() for p in (root / 'UITests').rglob('*.swift'))
all_files = sorted(set(activity_files + shared_sources + test_sources + plain_files + [f for p in platforms.values() for f in p['sources'] + p['resources']]))

objects = []
package_ref = ident('package', 'EnrichedMarkdown')
package_product = ident('package-product', 'EnrichedMarkdown')
package_build = ident('package-build', 'EnrichedMarkdown')
objects.append((package_ref, '{ isa = XCRemoteSwiftPackageReference; repositoryURL = "https://github.com/software-mansion-labs/enriched-markdown-ios.git"; requirement = { kind = exactVersion; version = 0.4.0; }; }'))
objects.append((package_product, f'{{ isa = XCSwiftPackageProductDependency; package = {package_ref}; productName = EnrichedMarkdown; }}'))
objects.append((package_build, f'{{ isa = PBXBuildFile; productRef = {package_product}; }}'))
file_ref = {path: ident('file', path) for path in all_files}
for path in all_files:
    if path == tot_license:
        objects.append((file_ref[path], f'{{ isa = PBXFileReference; lastKnownFileType = text; path = {q(path)}; sourceTree = SOURCE_ROOT; }}'))
        continue
    suffix = Path(path).suffix
    objects.append((file_ref[path], f'{{ isa = PBXFileReference; lastKnownFileType = {FILE_TYPES[suffix]}; path = {q(Path(path).name)}; sourceTree = "<group>"; }}'))

group_children = {'': [tot_license]}
for path in all_files:
    if path == tot_license:
        continue
    parts = Path(path).parts
    for depth in range(len(parts)):
        parent = '/'.join(parts[:depth])
        child = '/'.join(parts[:depth + 1])
        group_children.setdefault(parent, [])
        if child not in group_children[parent]:
            group_children[parent].append(child)

products = {name: ident('product', name) for name in platforms}
for name, product in products.items():
    objects.append((product, '{ isa = PBXFileReference; explicitFileType = wrapper.application; path = Tot.app; sourceTree = BUILT_PRODUCTS_DIR; }'))
widget_product = ident('product', 'ProjectWorkWidget')
objects.append((widget_product, '{ isa = PBXFileReference; explicitFileType = "wrapper.app-extension"; path = ProjectWorkWidget.appex; sourceTree = BUILT_PRODUCTS_DIR; }'))
products_group = ident('group', 'Products')
objects.append((products_group, f'{{ isa = PBXGroup; children = ({",".join(products.values())},{widget_product},); name = Products; sourceTree = "<group>"; }}'))


def group_id(path):
    return ident('group', path) if path else ident('group', 'main')


def child_id(path):
    return file_ref[path] if path in file_ref else group_id(path)


for parent, children in sorted(group_children.items()):
    children = sorted(children, key=lambda c: (c in file_ref, c))
    ids = ','.join(child_id(c) for c in children) + ','
    if parent:
        objects.append((group_id(parent), f'{{ isa = PBXGroup; children = ({ids}); path = {q(Path(parent).name)}; sourceTree = "<group>"; }}'))
    else:
        objects.append((group_id(''), f'{{ isa = PBXGroup; children = ({ids}{products_group},); sourceTree = "<group>"; }}'))

# The app and its embedded WidgetKit extension share the ActivityKit wire type.
widget = 'ProjectWorkWidget'
widget_target = ident('target', widget)
widget_sources = []
for path in activity_files[:2]:
    build_id = ident('build', widget, path)
    widget_sources.append(build_id)
    objects.append((build_id, f'{{ isa = PBXBuildFile; fileRef = {file_ref[path]}; }}'))
widget_phase = ident('phase', widget, 'sources')
objects.append((widget_phase, f'{{ isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = ({",".join(widget_sources)},); runOnlyForDeploymentPostprocessing = 0; }}'))
widget_configs = []
for configuration in ('Debug', 'Release'):
    config = ident('config', widget, configuration)
    widget_configs.append(config)
    values = {'APPLICATION_EXTENSION_API_ONLY': 'YES', 'CODE_SIGN_STYLE': 'Automatic', 'SDKROOT': 'iphoneos',
              'SUPPORTED_PLATFORMS': 'iphoneos iphonesimulator', 'IPHONEOS_DEPLOYMENT_TARGET': '27.0',
              'TARGETED_DEVICE_FAMILY': '1', 'PRODUCT_NAME': widget, 'SKIP_INSTALL': 'YES',
              'PRODUCT_BUNDLE_IDENTIFIER': '$(TOT_IOS_BUNDLE_ID).projectwork',
              'PRODUCT_BUNDLE_IDENTIFIER[sdk=iphonesimulator*]': '$(TOT_IOS_SIMULATOR_BUNDLE_ID).projectwork', 'INFOPLIST_FILE': 'LiveActivity/Info.plist',
              'LD_RUNPATH_SEARCH_PATHS': '$(inherited) @executable_path/Frameworks @executable_path/../../Frameworks'}
    objects.append((config, f'{{ isa = XCBuildConfiguration; buildSettings = {settings(values)}; name = {configuration}; }}'))
widget_config_list = ident('configlist', widget)
objects.append((widget_config_list, f'{{ isa = XCConfigurationList; buildConfigurations = ({",".join(widget_configs)},); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release; }}'))
objects.append((widget_target, f'{{ isa = PBXNativeTarget; buildConfigurationList = {widget_config_list}; buildPhases = ({widget_phase},); buildRules = (); dependencies = (); name = {widget}; productName = {widget}; productReference = {widget_product}; productType = "com.apple.product-type.app-extension"; }}'))
widget_proxy = ident('proxy', widget)
widget_dependency = ident('dependency', widget)
objects.append((widget_proxy, f'{{ isa = PBXContainerItemProxy; containerPortal = {ident("project")}; proxyType = 1; remoteGlobalIDString = {widget_target}; remoteInfo = {widget}; }}'))
objects.append((widget_dependency, f'{{ isa = PBXTargetDependency; target = {widget_target}; targetProxy = {widget_proxy}; }}'))
embed_file = ident('build', 'iOS', widget)
embed_phase = ident('phase', 'iOS', 'extensions')
objects.append((embed_file, f'{{ isa = PBXBuildFile; fileRef = {widget_product}; settings = {{ ATTRIBUTES = (RemoveHeadersOnCopy,); }}; }}'))
objects.append((embed_phase, f'{{ isa = PBXCopyFilesBuildPhase; buildActionMask = 2147483647; dstPath = ""; dstSubfolderSpec = 13; files = ({embed_file},); name = "Embed App Extensions"; runOnlyForDeploymentPostprocessing = 0; }}'))

targets = {}
for name, platform in platforms.items():
    sources = shared_sources + platform['sources']
    build = {}
    for path in sources + platform['resources']:
        build[path] = ident('build', name, path)
        objects.append((build[path], f'{{ isa = PBXBuildFile; fileRef = {file_ref[path]}; }}'))
    sources_phase, frameworks_phase, resources_phase = (ident('phase', name, kind) for kind in ('sources', 'frameworks', 'resources'))
    objects.append((sources_phase, f'{{ isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = ({",".join(build[p] for p in sources)},); runOnlyForDeploymentPostprocessing = 0; }}'))
    objects.append((frameworks_phase, f'{{ isa = PBXFrameworksBuildPhase; buildActionMask = 2147483647; files = ({package_build},); runOnlyForDeploymentPostprocessing = 0; }}'))
    objects.append((resources_phase, f'{{ isa = PBXResourcesBuildPhase; buildActionMask = 2147483647; files = ({",".join(build[p] for p in platform["resources"])},); runOnlyForDeploymentPostprocessing = 0; }}'))
    common = {
        'ASSETCATALOG_COMPILER_APPICON_NAME': 'AppIcon', 'CODE_SIGN_STYLE': 'Automatic',
        'GENERATE_INFOPLIST_FILE': 'NO', 'PRODUCT_NAME': 'Tot', 'ENABLE_USER_SCRIPT_SANDBOXING': 'YES',
        'ENABLE_PREVIEWS': 'YES', 'SWIFT_EMIT_LOC_STRINGS': 'YES',
    }
    if name == 'iOS':
        specific = {
            'SDKROOT': 'iphoneos', 'SUPPORTED_PLATFORMS': 'iphoneos iphonesimulator',
            'INFOPLIST_FILE': 'iOS/Resources/Info.plist', 'PRODUCT_BUNDLE_IDENTIFIER': '$(TOT_IOS_BUNDLE_ID)',
            'PRODUCT_BUNDLE_IDENTIFIER[sdk=iphonesimulator*]': '$(TOT_IOS_SIMULATOR_BUNDLE_ID)',
            'CODE_SIGN_ENTITLEMENTS': 'iOS/Tot.entitlements',
            'TARGETED_DEVICE_FAMILY': '1', 'SUPPORTS_MACCATALYST': 'NO',
            # Cargo builds Rune and its pinned dependencies outside Xcode's source tree.
            'LIBRARY_SEARCH_PATHS': '$(inherited) "$(BUILT_PRODUCTS_DIR)/Rune"',
            'OTHER_LDFLAGS': '$(inherited) -ltot_rune -lc++ -liconv -lz -framework Metal -framework MetalKit -framework QuartzCore -framework CoreGraphics -framework CoreText -framework Security -framework SystemConfiguration -framework CoreFoundation -framework UIKit -framework Foundation -framework AVFoundation -framework CoreMedia -framework CoreVideo -framework AudioToolbox -framework VideoToolbox -framework GameController',
            'LD_RUNPATH_SEARCH_PATHS': '$(inherited) @executable_path/Frameworks',
        }
    else:
        specific = {
            'SDKROOT': 'macosx', 'SUPPORTED_PLATFORMS': 'macosx',
            'INFOPLIST_FILE': 'macOS/Resources/Info.plist', 'PRODUCT_BUNDLE_IDENTIFIER': '$(TOT_MACOS_BUNDLE_ID)',
            'CODE_SIGN_ENTITLEMENTS': 'macOS/Tot.entitlements', 'ENABLE_HARDENED_RUNTIME': 'YES',
            'COMBINE_HIDPI_IMAGES': 'YES', 'LD_RUNPATH_SEARCH_PATHS': '$(inherited) @executable_path/../Frameworks',
        }
    deployment = {'IPHONEOS_DEPLOYMENT_TARGET': '27.0'} if name == 'iOS' else {'MACOSX_DEPLOYMENT_TARGET': '27.0'}
    config_ids = []
    for configuration, extra in (
        ('Debug', {'SWIFT_OPTIMIZATION_LEVEL': '-Onone', 'DEBUG_INFORMATION_FORMAT': 'dwarf', 'SWIFT_ACTIVE_COMPILATION_CONDITIONS': 'DEBUG', 'ONLY_ACTIVE_ARCH': 'YES'}),
        ('Release', {'SWIFT_OPTIMIZATION_LEVEL': '-O', 'DEBUG_INFORMATION_FORMAT': 'dwarf-with-dsym', 'VALIDATE_PRODUCT': 'YES'}),
    ):
        config = ident('config', name, configuration)
        config_ids.append(config)
        objects.append((config, f'{{ isa = XCBuildConfiguration; buildSettings = {settings({**common, **specific, **deployment, **extra})}; name = {configuration}; }}'))
    config_list = ident('configlist', name)
    objects.append((config_list, f'{{ isa = XCConfigurationList; buildConfigurations = ({",".join(config_ids)},); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release; }}'))
    target = ident('target', name)
    targets[name] = target
    rune_phase = ident('phase', name, 'rune')
    rune_script = 'exec /bin/sh "$SRCROOT/Tools/build-rune.sh"'
    objects.append((rune_phase, f'{{ isa = PBXShellScriptBuildPhase; alwaysOutOfDate = 1; buildActionMask = 2147483647; files = (); name = "Build Rune workspace"; runOnlyForDeploymentPostprocessing = 0; shellPath = /bin/sh; shellScript = {q(rune_script)}; }}'))
    panels_phase = ident('phase', name, 'panels')
    panels_script = 'exec /bin/sh "$SRCROOT/Tools/build-panels.sh" "$TARGET_BUILD_DIR/$UNLOCALIZED_RESOURCES_FOLDER_PATH/HostPanels"'
    prebuilt = '$(TOT_IOS_PREBUILT_PANELS)'
    panel_assets = ('themes.json', 'draft.js', 'limits.js', 'orb.js', 'thread.js')
    panel_inputs = ['$(SRCROOT)/Tools/build-panels.sh', f'{prebuilt}/BrandMarks.xcassets']
    panel_inputs += [f'{prebuilt}/{asset}' for asset in panel_assets]
    catalog_file_list = f'{prebuilt}/BrandMarks.xcfilelist'
    panels = '$(TARGET_BUILD_DIR)/$(UNLOCALIZED_RESOURCES_FOLDER_PATH)/HostPanels'
    panel_outputs = [panels] + [f'{panels}/{asset}' for asset in (*panel_assets, 'BrandMarks.bundle', 'BrandMarks.bundle/Assets.car', 'BrandMarks.bundle/Info.plist')]
    objects.append((panels_phase, f'{{ isa = PBXShellScriptBuildPhase; alwaysOutOfDate = 1; buildActionMask = 2147483647; files = (); inputPaths = ({",".join(q(v) for v in panel_inputs)},); inputFileListPaths = ({q(catalog_file_list)},); outputPaths = ({",".join(q(v) for v in panel_outputs)},); name = "Bundle native resources"; runOnlyForDeploymentPostprocessing = 0; shellPath = /bin/sh; shellScript = {q(panels_script)}; }}'))
    rune_target = ident('target', 'Rune')
    rune_list = ident('configlist', 'Rune')
    rune_configs = []
    for configuration in ('Debug', 'Release'):
        config = ident('config', 'Rune', configuration)
        rune_configs.append(config)
        objects.append((config, f'{{ isa = XCBuildConfiguration; buildSettings = {{ SDKROOT = iphoneos; SUPPORTED_PLATFORMS = "iphoneos iphonesimulator"; IPHONEOS_DEPLOYMENT_TARGET = 27.0; }}; name = {configuration}; }}'))
    objects.append((rune_list, f'{{ isa = XCConfigurationList; buildConfigurations = ({",".join(rune_configs)},); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release; }}'))
    objects.append((rune_target, f'{{ isa = PBXAggregateTarget; buildConfigurationList = {rune_list}; buildPhases = ({rune_phase},); dependencies = (); name = "Tot Rune"; productName = "Tot Rune"; }}'))
    rune_dep = ident('dependency', 'Rune')
    objects.append((rune_dep, f'{{ isa = PBXTargetDependency; target = {rune_target}; }}'))
    objects.append((target, f'{{ isa = PBXNativeTarget; buildConfigurationList = {config_list}; buildPhases = ({sources_phase},{frameworks_phase},{resources_phase},{panels_phase},{embed_phase},); buildRules = (); dependencies = ({widget_dependency},{rune_dep},); packageProductDependencies = ({package_product},); name = {q(platform["target"])}; productName = Tot; productReference = {products[name]}; productType = "com.apple.product-type.application"; }}'))

test_target = ident('target', 'UITests')
test_product = ident('product', 'UITests')
objects.append((test_product, '{ isa = PBXFileReference; explicitFileType = wrapper.cfbundle; path = TotUITests.xctest; sourceTree = BUILT_PRODUCTS_DIR; }'))
test_builds = []
for path in test_sources:
    build_id = ident('build', 'UITests', path)
    test_builds.append(build_id)
    objects.append((build_id, f'{{ isa = PBXBuildFile; fileRef = {file_ref[path]}; }}'))
test_phase = ident('phase', 'UITests', 'sources')
objects.append((test_phase, f'{{ isa = PBXSourcesBuildPhase; buildActionMask = 2147483647; files = ({",".join(test_builds)},); runOnlyForDeploymentPostprocessing = 0; }}'))
proxy = ident('proxy', 'UITests')
dependency = ident('dependency', 'UITests')
objects.append((proxy, f'{{ isa = PBXContainerItemProxy; containerPortal = {ident("project")}; proxyType = 1; remoteGlobalIDString = {targets["iOS"]}; remoteInfo = "Tot iOS"; }}'))
objects.append((dependency, f'{{ isa = PBXTargetDependency; target = {targets["iOS"]}; targetProxy = {proxy}; }}'))
test_configs = []
for configuration in ('Debug', 'Release'):
    config = ident('config', 'UITests', configuration)
    test_configs.append(config)
    values = {'SDKROOT': 'iphoneos', 'SUPPORTED_PLATFORMS': 'iphoneos iphonesimulator', 'IPHONEOS_DEPLOYMENT_TARGET': '27.0',
              'TARGETED_DEVICE_FAMILY': '1', 'GENERATE_INFOPLIST_FILE': 'YES', 'PRODUCT_NAME': 'TotUITests',
              'PRODUCT_BUNDLE_IDENTIFIER': '$(TOT_IOS_BUNDLE_ID).uitests',
              'PRODUCT_BUNDLE_IDENTIFIER[sdk=iphonesimulator*]': '$(TOT_IOS_SIMULATOR_BUNDLE_ID).uitests', 'TEST_TARGET_NAME': 'Tot iOS', 'CODE_SIGN_STYLE': 'Automatic'}
    objects.append((config, f'{{ isa = XCBuildConfiguration; buildSettings = {settings(values)}; name = {configuration}; }}'))
test_config_list = ident('configlist', 'UITests')
objects.append((test_config_list, f'{{ isa = XCConfigurationList; buildConfigurations = ({",".join(test_configs)},); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release; }}'))
objects.append((test_target, f'{{ isa = PBXNativeTarget; buildConfigurationList = {test_config_list}; buildPhases = ({test_phase},); buildRules = (); dependencies = ({dependency},); name = TotUITests; productName = TotUITests; productReference = {test_product}; productType = "com.apple.product-type.bundle.ui-testing"; }}'))

project_configs = []
for configuration, extra in (('Debug', {}), ('Release', {})):
    config = ident('projectconfig', configuration)
    project_configs.append(config)
    values = {'CLANG_ENABLE_MODULES': 'YES', 'SWIFT_VERSION': '6.0', 'SWIFT_STRICT_CONCURRENCY': 'complete', **extra}
    objects.append((config, f'{{ isa = XCBuildConfiguration; baseConfigurationReference = {file_ref["Config/Base.xcconfig"]}; buildSettings = {settings(values)}; name = {configuration}; }}'))
project_config_list = ident('configlist', 'project')
objects.append((project_config_list, f'{{ isa = XCConfigurationList; buildConfigurations = ({",".join(project_configs)},); defaultConfigurationIsVisible = 0; defaultConfigurationName = Release; }}'))
project = ident('project')
attributes = ' '.join(f'{target} = {{ CreatedOnToolsVersion = 27.1; }};' for target in targets.values())
objects.append((project, f'{{ isa = PBXProject; attributes = {{ BuildIndependentTargetsInParallel = YES; LastSwiftUpdateCheck = 2710; LastUpgradeCheck = 2710; TargetAttributes = {{ {attributes} }}; }}; buildConfigurationList = {project_config_list}; compatibilityVersion = "Xcode 14.0"; developmentRegion = en; hasScannedForEncodings = 0; knownRegions = (en,Base,); mainGroup = {group_id("")}; packageReferences = ({package_ref},); productRefGroup = {products_group}; projectDirPath = ""; projectRoot = ""; targets = ({",".join(targets.values())},{rune_target},{widget_target},{test_target},); }}'))

body = '\n'.join(f'\t\t{key} = {value};' for key, value in sorted(objects))
pbxproj = f'// !$*UTF8*$!\n{{\n\tarchiveVersion = 1;\n\tclasses = {{}};\n\tobjectVersion = 56;\n\tobjects = {{\n{body}\n\t}};\n\trootObject = {project};\n}}\n'
bundle = root / 'Tot.xcodeproj'
(bundle / 'xcshareddata/xcschemes').mkdir(parents=True, exist_ok=True)
(bundle / 'project.pbxproj').write_text(pbxproj)

for name, platform in platforms.items():
    ref = f'<BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="{targets[name]}" BuildableName="Tot.app" BlueprintName={q(platform["target"])} ReferencedContainer="container:Tot.xcodeproj"/>'
    scheme = f'''<?xml version="1.0" encoding="UTF-8"?>
<Scheme LastUpgradeVersion="2710" version="1.3">
<BuildAction parallelizeBuildables="YES" buildImplicitDependencies="YES"><BuildActionEntries><BuildActionEntry buildForTesting="YES" buildForRunning="YES" buildForProfiling="YES" buildForArchiving="YES" buildForAnalyzing="YES">{ref}</BuildActionEntry></BuildActionEntries></BuildAction>
<TestAction buildConfiguration="Debug" selectedDebuggerIdentifier="Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier="Xcode.IDEFoundation.Launcher.LLDB" shouldUseLaunchSchemeArgsEnv="YES"><Testables><TestableReference skipped="NO"><BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="{test_target}" BuildableName="TotUITests.xctest" BlueprintName="TotUITests" ReferencedContainer="container:Tot.xcodeproj"/></TestableReference></Testables></TestAction>
<LaunchAction buildConfiguration="Debug" selectedDebuggerIdentifier="Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier="Xcode.IDEFoundation.Launcher.LLDB" launchStyle="0" useCustomWorkingDirectory="NO" ignoresPersistentStateOnLaunch="NO" debugDocumentVersioning="YES" debugServiceExtension="internal" allowLocationSimulation="YES"><BuildableProductRunnable runnableDebuggingMode="0">{ref}</BuildableProductRunnable></LaunchAction>
<ProfileAction buildConfiguration="Release" shouldUseLaunchSchemeArgsEnv="YES" savedToolIdentifier="" useCustomWorkingDirectory="NO" debugDocumentVersioning="YES"><BuildableProductRunnable runnableDebuggingMode="0">{ref}</BuildableProductRunnable></ProfileAction>
<AnalyzeAction buildConfiguration="Debug"/><ArchiveAction buildConfiguration="Release" revealArchiveInOrganizer="YES"/>
</Scheme>
'''
    (bundle / f'xcshareddata/xcschemes/{platform["target"]}.xcscheme').write_text(scheme)
print(f'Wrote Tot.xcodeproj: {len(shared_sources)} shared Swift files, targets {", ".join(p["target"] for p in platforms.values())}')
