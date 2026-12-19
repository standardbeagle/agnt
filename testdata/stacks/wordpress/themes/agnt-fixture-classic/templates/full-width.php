<?php
/*
Template Name: Agnt Fixture Full Width
*/
?>
<?php get_header(); ?>
<main class="fixture-full-width">
<?php
while ( have_posts() ) {
    the_post();
    get_template_part( 'template-parts/content', 'card', array( 'title' => get_the_title() ) );
}
?>
</main>
<?php get_footer(); ?>
