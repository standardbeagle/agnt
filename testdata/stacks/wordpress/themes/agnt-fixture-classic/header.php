<!doctype html>
<html <?php language_attributes(); ?>>
<head>
<meta charset="<?php bloginfo( 'charset' ); ?>">
<title><?php get_template_part( 'template-parts/title' ); ?></title>
<?php wp_head(); ?>
</head>
<body <?php body_class(); ?>>
<?php wp_body_open(); ?>
<header class="fixture-banner classic-banner" data-agnt-fixture="banner">Lorem ipsum dolor</header>
<div data-agnt-fixture="generic"></div>
<span class="flex" data-agnt-fixture="utility"></span>
