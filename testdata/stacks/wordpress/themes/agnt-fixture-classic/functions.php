<?php
// SPDX-License-Identifier: GPL-2.0-or-later
add_action( 'wp_enqueue_scripts', function () {
    wp_enqueue_style( 'agnt-parent', get_template_directory_uri() . '/style.css' );
    if ( is_child_theme() ) {
        wp_enqueue_style( 'agnt-child', get_stylesheet_uri(), array( 'agnt-parent' ) );
    }
} );
