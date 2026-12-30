import json
import unittest
from unittest.mock import patch

import numpy as np

from backend.services.seam_quality import _photo_repair, _registered, check_seams


class SeamQualityTests(unittest.TestCase):
    def setUp(self):
        self.photo = np.full((256, 256, 3), 105, np.uint8)
        self.k = np.float32([[120, 0, 128], [0, 120, 128], [0, 0, 1]])
        self.image = np.full((512, 1024, 3), 98, np.uint8)
        self.image[256:] = 112
        self.owner = np.zeros(self.image.shape[:2], np.int16)
        self.owner[256:] = 1

    def run_pass(self, image, owner):
        return check_seams(image, owner, [self.photo]*2, [self.k.T]*2, np.ones((2, 3), np.float32))

    def test_detects_exposure_step_without_changing_unsupported_views(self):
        before = self.image.copy()
        report = self.run_pass(self.image, self.owner)
        json.dumps(report, allow_nan=False)
        self.assertGreater(report['accepted'], 0)
        self.assertLess(report['mean_jump_after'], report['mean_jump_before'])
        np.testing.assert_array_equal(self.image[:, :240], before[:, :240])
        np.testing.assert_array_equal(self.image[300:], before[300:])

    def test_vertical_seam_is_checked_in_correct_orientation(self):
        self.image.fill(90)
        self.image[:, 512:] = 112
        self.owner.fill(0)
        self.owner[:, 512:] = 1
        report = self.run_pass(self.image, self.owner)
        self.assertGreater(report['accepted'], 0)
        self.assertTrue(all(item[1] == 512 for item in report['repairs']))

    def test_no_proposal_across_missing_evidence(self):
        self.owner[250] = -1
        original = self.image.copy()
        report = self.run_pass(self.image, self.owner)
        self.assertEqual(report['accepted'], 0)
        np.testing.assert_array_equal(self.image, original)

    def test_clean_input_is_unchanged_and_no_reprojection_runs(self):
        self.image.fill(130)
        with patch('backend.services.seam_quality._source_patches') as project:
            self.assertEqual(self.run_pass(self.image, self.owner)['flagged'], 0)
            project.assert_not_called()

    def test_rejects_blurring_or_large_exposure_shift(self):
        textured = self.image[208:304, 450:546].copy()
        textured[:, ::2] += 70
        self.assertIsNone(_photo_repair(textured, [np.full_like(textured, 140)])[0])
        self.assertIsNone(_photo_repair(textured, [textured-80])[0])

    def test_rejects_unrelated_texture_and_large_parallax(self):
        rng = np.random.default_rng(44)
        im = rng.integers(10, 245, (96, 96, 3), np.uint8)
        other = im.copy()
        other[48:] = np.roll(im[48:], 26, axis=1)
        self.assertIsNone(_registered(im, other))
        self.assertIsNone(_photo_repair(im, [other])[0])

    def test_registered_candidate_recovers_small_motion(self):
        rng = np.random.default_rng(42)
        source = rng.integers(0, 255, (96, 96, 3), np.uint8)
        target = source.copy()
        target[48:] = np.roll(source[48:], 6, axis=1)
        corrected = _registered(target, source)
        self.assertIsNotNone(corrected)
        np.testing.assert_array_equal(corrected[73, 25:70], target[73, 25:70])

class IsolatedViewTests(unittest.TestCase):
    def rebuild(self, connected=True, failed=False):
        from types import SimpleNamespace
        from backend.services import panorama_service as service
        from backend.services import spherical

        images = [np.zeros((32, 64, 3), np.uint8)] * 7
        original = SimpleNamespace(components=[[0, 1, 2, 3, 4, 5], [6]])
        retry = SimpleNamespace(components=[list(range(7))]) if connected else original
        analysis = dict(can_stitch=True, used_image_indices=list(range(6)),
                        excluded_image_indices=[6], pairs=[])
        verified = dict(analysis, used_image_indices=list(range(7)), excluded_image_indices=[])
        result = (images[0], np.full((32, 64), 255, np.uint8),
                  [{"inlier_ratio": .8}], {"coverage_report": {}})
        with (
            patch.object(service, 'prepare_spherical_matches', side_effect=[original, retry]) as match,
            patch.object(service, 'analyze_image_sequence', side_effect=[analysis, verified]),
            patch.object(service, 'subset_spherical_matches', return_value=original),
            patch.object(spherical, 'reconstruct_sphere', side_effect=(
                [service.StitchingError('bad fit'), result] if failed else [result]
            )) as render,
        ):
            _, _, meta = service.reconstruct_hybrid_panorama(
                images, capture_views=['around']*6 + ['bottom'], fill_gaps=False
            )
        self.assertIs(match.call_args.kwargs['reuse_features'], original)
        self.assertIs(render.call_args.kwargs['prepared'], retry if connected and not failed else original)
        return meta

    def test_connected_retry_uses_complete_set(self):
        self.assertEqual(self.rebuild()['image_count'], 7)

    def test_disconnected_retry_retains_exclusion(self):
        self.assertEqual(self.rebuild(connected=False)['excluded_image_indices'], [6])

    def test_failed_retry_fit_uses_verified_subset(self):
        self.assertEqual(self.rebuild(failed=True)['excluded_image_indices'], [6])

class RenderRepeatabilityTests(unittest.TestCase):
    def test_worker_reuse_does_not_change_initial_random_state(self):
        import cv2
        from backend import main

        def sample():
            values = np.empty((16, 16), np.float32)
            cv2.randu(values, 0, 1)
            return values

        with patch.object(main, "reconstruct_hybrid_panorama", side_effect=sample):
            first = main._render_tour()
            sample()
            second = main._render_tour()
        np.testing.assert_array_equal(first, second)
