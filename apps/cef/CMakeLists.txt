cmake_minimum_required(VERSION 3.20)
project(TotChromium LANGUAGES C CXX OBJCXX)
set(CMAKE_OBJCXX_STANDARD 23)
set(CMAKE_OBJCXX_STANDARD_REQUIRED ON)
if(NOT APPLE)
  message(FATAL_ERROR "The experimental Tot Chromium helper is currently for macOS.")
endif()
if(NOT CEF_ROOT)
  message(FATAL_ERROR "Set CEF_ROOT to an extracted Apple Silicon CEF SDK.")
endif()
if(DEFINED USE_SANDBOX AND NOT USE_SANDBOX)
  message(FATAL_ERROR "Tot Chromium requires CEF's subprocess sandbox.")
endif()
list(APPEND CMAKE_MODULE_PATH "${CEF_ROOT}/cmake")
find_package(CEF REQUIRED)
add_subdirectory("${CEF_LIBCEF_DLL_WRAPPER_PATH}" libcef_dll_wrapper)
set(BROKER "Tot Chromium")
set(BUNDLE "$<TARGET_BUNDLE_DIR:tot-chromium>")
add_executable(tot-chromium MACOSX_BUNDLE broker.mm)
set_target_properties(tot-chromium PROPERTIES OUTPUT_NAME "${BROKER}"
  MACOSX_BUNDLE_GUI_IDENTIFIER "dev.tot.chromium")
SET_EXECUTABLE_TARGET_PROPERTIES(tot-chromium)
target_link_libraries(tot-chromium libcef_dll_wrapper ${CEF_STANDARD_LIBS})
add_custom_command(TARGET tot-chromium POST_BUILD
  COMMAND "${CMAKE_COMMAND}" -E make_directory "${BUNDLE}/Contents/Frameworks"
  COMMAND ditto "${CEF_ROOT}/Release/Chromium Embedded Framework.framework"
    "${BUNDLE}/Contents/Frameworks/Chromium Embedded Framework.framework"
  VERBATIM)
foreach(suffix IN LISTS CEF_HELPER_APP_SUFFIXES)
  string(REPLACE ":" ";" suffix_parts "${suffix}")
  list(GET suffix_parts 0 name_suffix)
  list(GET suffix_parts 1 target_suffix)
  list(GET suffix_parts 2 plist_suffix)
  set(helper "cef-helper${target_suffix}")
  set(name "${BROKER} Helper${name_suffix}")
  add_executable("${helper}" MACOSX_BUNDLE subprocess.cc)
  set_target_properties("${helper}" PROPERTIES OUTPUT_NAME "${name}"
    MACOSX_BUNDLE_GUI_IDENTIFIER "dev.tot.chromium.helper${plist_suffix}")
  SET_EXECUTABLE_TARGET_PROPERTIES("${helper}")
  target_link_libraries("${helper}" libcef_dll_wrapper ${CEF_STANDARD_LIBS})
  add_dependencies(tot-chromium "${helper}")
  add_custom_command(TARGET tot-chromium POST_BUILD
    COMMAND ditto "$<TARGET_BUNDLE_DIR:${helper}>" "${BUNDLE}/Contents/Frameworks/${name}.app"
    COMMAND codesign --force --sign - "${BUNDLE}/Contents/Frameworks/${name}.app"
    VERBATIM)
endforeach()
add_custom_command(TARGET tot-chromium POST_BUILD
  COMMAND codesign --force --sign - "${BUNDLE}" VERBATIM)
