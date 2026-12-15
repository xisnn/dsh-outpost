cmake_minimum_required(VERSION 3.22.1)
project(dsh_adb_pairing LANGUAGES CXX)

find_package(boringssl REQUIRED CONFIG)

add_library(dsh-adb-pairing SHARED
    adb_pairing.cpp
)

target_link_libraries(dsh-adb-pairing
    boringssl::crypto_static
)
