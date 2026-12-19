<?php
// SPDX-License-Identifier: GPL-2.0-or-later
add_action( 'wp_enqueue_scripts', function () {
    wp_enqueue_style( 'agnt-extra', get_theme_file_uri( 'assets/css/extra.css' ) );
} );
