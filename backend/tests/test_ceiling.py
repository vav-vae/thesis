import unittest
from types import SimpleNamespace
from unittest.mock import patch

import cv2
import numpy as np

from backend.services.ceiling import _feather_upper_wall_ring, correct_ceiling, fit_ceiling_plane, project_points, restore_zenith


def ceiling_fixture(count=7, corrupt=False):
    x, y = np.meshgrid(np.linspace(60, 260, 8), np.linspace(50, 190, 6))
    plane = np.column_stack((x.ravel(), y.ravel()))
    transforms = [np.array([[1., 0., 2 * (i - count // 2)], [0., 1., 0], [0., 0., 1.]]) for i in range(count)]
    features = [SimpleNamespace(img_size=(320, 240), keypoints=[cv2.KeyPoint(float(x), float(y), 1) for x, y in project_points(np.linalg.inv(h), plane)]) for h in transforms]
    pairs, reports = [None] * (count * count), []
    bad_edges = {(0, 1), (0, 3), (1, 5), (2, 6), (4, 6)} if corrupt else set()
    for i in range(count):
        for j in range(i + 1, count):
            mapping = np.roll(np.arange(len(plane)).reshape(6, 8), 2, axis=1).ravel() if (i, j) in bad_edges else np.arange(len(plane))
            matches = [cv2.DMatch(k, int(target), 1.) for k, target in enumerate(mapping)]
            pairs[i * count + j] = SimpleNamespace(getMatches=lambda m=matches: m, getInliers=lambda: [1] * len(plane))
            reports.append({'from_index': i, 'to_index': j})
    prepared = SimpleNamespace(features=features, pairwise=pairs, reports=reports,
                               working=[np.full((240, 320, 3), 120, np.uint8) for _ in range(count)])
    return prepared, transforms, plane


class CeilingTests(unittest.TestCase):
    def test_local_alignment_reduces_shift_without_using_missing_pixels(self):
        from backend.services.ceiling import _align_transition
        rng = np.random.default_rng(12)
        target = cv2.GaussianBlur(rng.integers(0, 256, (160, 1024, 3), np.uint8), (5, 5), 1)
        layer = np.roll(target, 5, axis=1)
        shared = np.ones(target.shape[:2], bool)
        shared[:, 480:520] = False
        fade = np.linspace(1, 0, len(target), dtype=np.float32)
        result = _align_transition(target, layer, shared, fade)
        np.testing.assert_array_equal(result[:, 480:520], layer[:, 480:520])
        sample = np.s_[80:120, 100:400]
        before = cv2.absdiff(target, layer)[sample].mean()
        self.assertLess(cv2.absdiff(target, result)[sample].mean(), before / 2)

    def test_transition_prefers_focused_texture_and_preserves_flat_fade(self):
        from backend.services.ceiling import _detail_alpha
        sharp = np.full((64, 128, 3), 40, np.uint8)
        sharp[:, 1::2] = 200
        flat = np.full_like(sharp, 120)
        alpha = np.full(sharp.shape[:2], .5, np.float32)
        self.assertGreater(_detail_alpha(flat, sharp, alpha).mean(), .9)
        self.assertLess(_detail_alpha(sharp, flat, alpha).mean(), .1)
        np.testing.assert_array_equal(_detail_alpha(flat, flat + 20, alpha), alpha)

    def test_shifted_lines_do_not_double_at_strip_or_wrap_boundary(self):
        from backend.services.ceiling import _feather_layer
        scene = np.full((270, 128, 3), 25, np.uint8)
        scene[:, :3] = 230
        layer = np.roll(scene, 5, axis=1)
        mask = np.full(scene.shape[:2], 255, np.uint8)
        def render(offset):
            result = np.roll(scene, offset, axis=1)
            _feather_layer(result, mask.copy(), np.roll(layer, offset, axis=1), mask,
                           np.full(270, .25, np.float32), 1)
            return np.roll(result, -offset, axis=1)
        result = render(0)
        np.testing.assert_array_equal(result, render(42))
        np.testing.assert_array_equal(result[127], result[128])
        self.assertLess(int(result[128, 6, 0]), 40)
        self.assertGreater(int(result[128, 1, 0]), 210)

    def test_upper_wall_correction_requires_a_continuous_ring(self):
        rotation = cv2.Rodrigues(np.float64([np.deg2rad(30), 0, 0]))[0].astype(np.float32)
        prepared = SimpleNamespace(working=[np.zeros((10, 10, 3), np.uint8)] * 4)
        panorama = np.full((180, 360, 3), 40, np.uint8)
        evidence = np.full((180, 360), 255, np.uint8)
        layer = np.full_like(panorama, 120)
        layer_evidence = np.zeros_like(evidence)
        layer_evidence[34:78] = 255
        layer_evidence[34:78, 30:40] = 0

        with patch('backend.services.spherical._render_spherical_photos', return_value=(layer, layer_evidence, 0)):
            self.assertFalse(_feather_upper_wall_ring(
                prepared, [None] * 4, [rotation] * 4, ['top'] * 4, panorama, evidence, None,
            ))
            self.assertTrue(np.all(panorama == 40))
            layer_evidence[34:78] = 255
            self.assertTrue(_feather_upper_wall_ring(
                prepared, [None] * 4, [rotation] * 4, ['top'] * 4, panorama, evidence, None,
            ))

        self.assertTrue(np.all(panorama[46:68] == 120))
        self.assertTrue(np.all(panorama[:34] == 40))
        self.assertTrue(np.all(panorama[78:] == 40))

    def test_overhead_photo_replaces_pole_without_changing_surrounding_rows(self):
        camera = cv2.detail.CameraParams()
        camera.focal, camera.aspect, camera.ppx, camera.ppy = 200., 1., 160., 120.
        rotation = cv2.Rodrigues(np.float64([np.pi / 2, 0, 0]))[0].astype(np.float32)
        photo = np.full((240, 320, 3), 120, np.uint8)
        prepared = SimpleNamespace(working=[photo])
        panorama = np.full((180, 360, 3), 40, np.uint8)
        evidence = np.full((180, 360), 255, np.uint8)
        evidence[0] = 0

        chosen = restore_zenith(
            prepared, [camera], [rotation], ['top'], panorama, evidence, [[1., 1., 1.]],
        )
        self.assertEqual(chosen['reference_index'], 0)
        self.assertEqual(chosen['polar_limit_degrees'], 52)
        self.assertTrue(np.all(panorama[:7] == 120))
        self.assertTrue(np.all(panorama[17:] == 40))
        self.assertTrue(np.all(evidence[0] == 255))

        # A narrow photo cannot supply the full angular cap.
        camera.focal = 1000.
        panorama[:] = 40
        self.assertIsNone(restore_zenith(
            prepared, [camera], [rotation], ['top'], panorama, evidence, [[1., 1., 1.]],
        ))
        self.assertTrue(np.all(panorama == 40))

    def test_overhead_photo_keeps_the_small_cap_when_seam_finding_fails(self):
        camera = cv2.detail.CameraParams()
        camera.focal, camera.aspect, camera.ppx, camera.ppy = 200., 1., 160., 120.
        rotation = cv2.Rodrigues(np.float64([np.pi / 2, 0, 0]))[0].astype(np.float32)
        prepared = SimpleNamespace(working=[np.full((240, 320, 3), 120, np.uint8)])
        panorama = np.full((180, 360, 3), 40, np.uint8)
        evidence = np.full((180, 360), 255, np.uint8)
        with patch('backend.services.ceiling._zenith_seam', side_effect=cv2.error):
            result = restore_zenith(prepared, [camera], [rotation], ['top'], panorama, evidence, [[1., 1., 1.]])
        self.assertEqual(result['polar_limit_degrees'], 18)
        self.assertTrue(np.all(panorama[:10] == 120))
        self.assertTrue(np.all(panorama[18:] == 40))

    def test_each_native_keypoint_vector_is_converted_once_per_correction(self):
        prepared, _, _ = ceiling_fixture(7)
        class NativeFeature:
            def __init__(self, source):
                self.points, self.img_size, self.reads = source.keypoints, source.img_size, 0
            @property
            def keypoints(self):
                self.reads += 1
                return list(self.points)
        prepared.features = [NativeFeature(f) for f in prepared.features]
        cameras = []
        for _ in range(7):
            camera = cv2.detail.CameraParams()
            camera.focal, camera.aspect, camera.ppx, camera.ppy = 200., 1., 160., 120.
            cameras.append(camera)
        rotations = [cv2.Rodrigues(np.float64([np.pi / 2, 0, 0]))[0].astype(np.float32)] * 7
        image = np.full((180, 360, 3), 120, np.uint8)
        evidence = np.full((180, 360), 255, np.uint8)
        with patch('backend.services.spherical._render_spherical_photos', return_value=(image, evidence, 0)):
            _, _, report = correct_ceiling(prepared, cameras, rotations, ['top'] * 7, image, evidence)
        self.assertTrue(report['applied'], report)
        self.assertTrue(all(feature.reads == 1 for feature in prepared.features))

    def test_repeated_trim_false_links_do_not_split_the_reference_plane(self):
        prepared, truth, points = ceiling_fixture(corrupt=True)
        transforms, quality = fit_ceiling_plane(prepared, list(range(7)), 0)
        self.assertTrue(quality['valid'], quality)
        self.assertGreaterEqual(quality['rejected_pairs'], 5)
        for index, matrix in transforms.items():
            source = project_points(np.linalg.inv(truth[index]), points)
            expected = project_points(np.linalg.inv(truth[0]), points)
            np.testing.assert_allclose(project_points(matrix, source), expected, atol=.01)

    def test_a_tree_without_independent_loop_evidence_is_not_accepted(self):
        prepared, _, _ = ceiling_fixture(3)
        prepared.reports = prepared.reports[:2]
        _, report = fit_ceiling_plane(prepared, [0, 1, 2], 0)
        self.assertFalse(report['valid'])

    def test_correction_keeps_walls_floor_and_original_panorama_unchanged(self):
        prepared, _, _ = ceiling_fixture(7)
        cameras = []
        for _ in range(7):
            camera = cv2.detail.CameraParams()
            camera.focal, camera.aspect, camera.ppx, camera.ppy = 200., 1., 160., 120.
            cameras.append(camera)
        rotations = [cv2.Rodrigues(np.float64([np.pi / 2, 0, 0]))[0].astype(np.float32)] * 7
        original = np.full((180, 360, 3), 40, np.uint8)
        evidence = np.full((180, 360), 255, np.uint8)
        cap = np.full_like(original, 120)
        cap_evidence = np.zeros_like(evidence)
        cap_evidence[:66] = 255
        with patch('backend.services.spherical._render_spherical_photos', return_value=(cap, cap_evidence, 0)) as render:
            result, covered, report = correct_ceiling(prepared, cameras, rotations, ['top'] * 7, original, evidence)
        self.assertTrue(report['applied'], report)
        self.assertEqual(render.call_args.kwargs['polar_limit'], 66)
        self.assertTrue(np.all(result[:28] == 120))
        np.testing.assert_array_equal(result[42:], original[42:])
        self.assertTrue(np.all(original == 40))
        np.testing.assert_array_equal(covered, evidence)

    def test_correction_accepts_a_covered_core_and_feathers_gaps_in_the_transition(self):
        prepared, _, _ = ceiling_fixture(7)
        camera = cv2.detail.CameraParams()
        camera.focal, camera.aspect, camera.ppx, camera.ppy = 200., 1., 160., 120.
        cameras = [camera] * 7
        rotation = cv2.Rodrigues(np.float64([np.pi / 2, 0, 0]))[0].astype(np.float32)
        original = np.full((180, 360, 3), 40, np.uint8)
        evidence = np.full((180, 360), 255, np.uint8)
        cap = np.full_like(original, 120)
        cap_evidence = np.zeros_like(evidence)
        cap_evidence[:66] = 255
        cap_evidence[30:66, -3:] = 0
        cap_evidence[30:66, 200:350] = 0
        evidence[56, 60] = 0

        with patch('backend.services.spherical._render_spherical_photos', return_value=(cap, cap_evidence, 0)):
            result, covered, report = correct_ceiling(prepared, cameras, [rotation] * 7, ['top'] * 7, original, evidence)

        self.assertTrue(report['applied'], report)
        self.assertEqual(report['cap_coverage_ratio'], 1)
        self.assertEqual(report['cap_coverage_limit_degrees'], 28)
        self.assertEqual(result[34, 240, 0], 40)
        self.assertEqual(result[34, -1, 0], 40)
        self.assertLess(result[34, 0, 0], result[34, 4, 0])
        self.assertLess(result[34, 4, 0], result[34, 10, 0])
        self.assertEqual(result[34, 10, 0], result[34, 180, 0])
        self.assertEqual(result[56, 60, 0], 120)
        self.assertEqual(covered[56, 60], 255)

    def test_overhead_reference_wins_against_seam_owner_in_either_order(self):
        from backend.services.spherical import _render_spherical_photos

        def camera(focal):
            result = cv2.detail.CameraParams()
            result.focal, result.aspect, result.ppx, result.ppy = focal, 1., 80., 60.
            return result

        overhead = cv2.Rodrigues(np.float64([np.pi / 2, 0, 0]))[0].astype(np.float32)
        reference = np.full((120, 160, 3), 45, np.uint8)
        alternate = np.full_like(reference, 180)
        for reference_index in (0, 1):
            with self.subTest(reference_index=reference_index):
                other = 1 - reference_index
                images, cameras = [alternate, alternate], [camera(60), camera(60)]
                images[reference_index], cameras[reference_index] = reference, camera(120)
                # Simulate low-resolution seams that prefer the alternate
                # everywhere. Inspect the full-resolution source selection.
                proposed = np.full((90, 180), other, np.int16)
                with patch('backend.services.spherical._seam_ownership',
                           return_value=(proposed, 0, np.ones((2, 3)))), patch(
                    'backend.services.spherical._blend_source_seams',
                    side_effect=lambda working, cams, rotations, owner, evidence, gains, fallback, progress: fallback,
                ) as blend:
                    result, covered, _ = _render_spherical_photos(
                        images, cameras, [overhead] * 2, 180, 90, seam_aware=True,
                        polar_limit=66, seam_mode="center", reference_index=reference_index,
                    )
                owners = blend.call_args.args[3]
                self.assertTrue(np.all(owners[:5] == reference_index))
                self.assertTrue(np.all(result[:5] == 45))
                self.assertTrue(np.any((owners[15:25] == other) & (covered[15:25] > 0)))
                self.assertFalse(np.any(covered[33:]))

    def test_no_overhead_photos_leave_existing_render_unchanged(self):
        prepared, _, _ = ceiling_fixture(3)
        original = np.full((60, 120, 3), 90, np.uint8)
        evidence = np.full((60, 120), 255, np.uint8)
        result, covered, report = correct_ceiling(prepared, [], [], None, original, evidence)
        self.assertIs(result, original)
        self.assertIs(covered, evidence)
        self.assertFalse(report['applied'])

    def test_incomplete_plane_coverage_keeps_the_original_ceiling(self):
        prepared, _, _ = ceiling_fixture(7)
        cameras = []
        for _ in range(7):
            camera = cv2.detail.CameraParams()
            camera.focal, camera.aspect, camera.ppx, camera.ppy = 200., 1., 160., 120.
            cameras.append(camera)
        rotations = [cv2.Rodrigues(np.float64([np.pi / 2, 0, 0]))[0].astype(np.float32)] * 7
        original = np.full((180, 360, 3), 90, np.uint8)
        evidence = np.full((180, 360), 255, np.uint8)
        with patch('backend.services.spherical._render_spherical_photos', return_value=(np.zeros_like(original), np.zeros_like(evidence), 0)):
            result, covered, report = correct_ceiling(prepared, cameras, rotations, ['top'] * 7, original, evidence)
        self.assertIs(result, original)
        self.assertIs(covered, evidence)
        self.assertFalse(report['applied'])
        self.assertEqual(report['cap_coverage_ratio'], 0)


if __name__ == '__main__':
    unittest.main()
